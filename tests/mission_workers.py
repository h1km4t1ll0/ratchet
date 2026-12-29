"""Check private role assignments and the boundary with public task recovery."""

import json
from threading import Event

from background_tasks import EngineFixture


ROLES = ("Planner", "Source researcher", "Boundary researcher", "Implementer", "Reviewer")
COUNTERS = ("callsUsed", "meteredCalls", "reportedTokens")


class WorkerChecks:
    def assert_worker_usage(self, task, *, current=True):
        workers = task["workerUsage"]
        if current:
            self.assertEqual(workers, json.loads(self.rows["task"])["workerUsage"])
        self.assertEqual(len(workers), len(ROLES))
        self.assertEqual(len(task["workerCalls"]), len(ROLES))
        for role, row, calls in zip(ROLES, workers, task["workerCalls"]):
            self.assertEqual(set(row), set(COUNTERS), role)
            self.assertTrue(all(type(value) is int for value in row.values()), role)
            self.assertEqual(row["callsUsed"], calls, role)
            self.assertTrue(0 <= row["meteredCalls"] <= calls, role)
            self.assertTrue(0 <= row["reportedTokens"] <= row["meteredCalls"] * (2**32 - 1), role)
        # Implementation and review share the last phase, including corrections.
        final = {key: workers[3][key] + workers[4][key] for key in COUNTERS}
        research = workers[:3] if task["phases"] == 4 else []
        self.assertEqual(task["phaseUsage"], [*research, final])
        for key in COUNTERS:
            self.assertEqual(sum(row[key] for row in workers), task[key], key)

    def assert_worker_receipt(self, receipt):
        task = receipt["task"]
        self.assert_worker_usage(task)
        counts = task["workerCalls"]
        self.assertEqual(counts, json.loads(self.rows["task"])["workerCalls"])
        self.assertEqual(len(counts), len(ROLES))
        self.assertTrue(all(type(n) is int and 1 <= n <= cap for n, cap in zip(counts, [4, 4, 4, 2, 2])))
        implemented = 1 + task["repairs"]
        self.assertEqual(counts[3:], [implemented, implemented - int(receipt["sourceCheck"]["repaired"])])
        self.assertEqual(sum(counts), task["callsUsed"])
        usage = task["phaseUsage"]
        self.assertEqual(usage, json.loads(self.rows["task"])["phaseUsage"])
        self.assertEqual([row["callsUsed"] for row in usage], counts[:3] + [sum(counts[3:])])
        for key in ("callsUsed", "meteredCalls", "reportedTokens"):
            self.assertEqual(sum(row[key] for row in usage), task[key])

    def assert_workers(self, expected, *, measurements=None):
        requests = self.host.requests
        self.assertEqual(len(requests), len(expected))
        for role, frame in zip(expected, requests):
            messages = frame["messages"]
            self.assertEqual(messages[0]["role"], "system")
            self.assertEqual(sum(m["role"] == "system" for m in messages), 1)
            system = messages[0]["content"]
            self.assertEqual(system.count("Mission role:"), 1)
            self.assertIn(f"Mission role: {ROLES[role]}.", system)
            if role == 1:
                # The implementer receives only the saved evidence prefix.
                self.assertIn("within the first 1024 characters", system)
            if role == 3:
                self.assertIn("1 to 32 non-overlapping edits", system)
                self.assertIn("only path, old and input as strings", system)
                self.assertIn("Never guess omitted text", system)
        task = json.loads(self.rows["task"])
        self.assertEqual(task["workerCalls"], [expected.count(i) for i in range(len(ROLES))])
        self.assertEqual(task["callsUsed"], len(requests))
        self.assert_worker_usage(task)
        if measurements is None:
            # The serial read and edit fixtures report 17 tokens for every call.
            measurements = [(calls, calls * 17) for calls in task["workerCalls"]]
        self.assertEqual([(row["meteredCalls"], row["reportedTokens"]) for row in task["workerUsage"]],
                         measurements)

    def assert_moved_worker_tokens_rejected(self, draft, verdict):
        damaged = Event()

        class SwappedUsage(self.db.RequestHandlerClass):
            def task_write(peer, rows, data):
                result = super().task_write(rows, data)
                task = json.loads(rows["task"])
                if (result == "saved" and task["completed"] == 2 and task["status"] == "running"
                        and not task["active"] and not damaged.is_set()):
                    # Preserve the totals while moving a token across phases.
                    task["workerUsage"][0]["reportedTokens"] -= 1
                    task["workerUsage"][1]["reportedTokens"] += 1
                    rows["task"] = json.dumps(task)
                    damaged.set()
                return result

        self.pair()
        self.db.RequestHandlerClass = SwappedUsage
        self.run_serial(draft, verdict, reject=True)
        self.assertTrue(damaged.is_set())
        self.assertEqual(len(self.host.requests), 2)
        self.assertEqual(json.loads(self.rows["task"])["completed"], 2)

    def assert_corrupt_workers_rejected(self, draft, verdict):
        class DamagedCheckpoint(self.db.RequestHandlerClass):
            def task_write(peer, rows, data):
                result = super().task_write(rows, data)
                task = json.loads(rows["task"])
                if (result == "saved" and task["completed"] == completed and task["status"] == "running"
                        and not task["active"] and not damaged.is_set()):
                    task["workerCalls"] = counts
                    rows["task"] = json.dumps(task)
                    damaged.set()
                return result

        self.pair()
        self.db.RequestHandlerClass = DamagedCheckpoint
        # A two-call planner lets a damaged record move one reservation
        # to a worker who has not started yet without changing the total.
        cases = (
            (1, False, [1, 0]),
            (1, False, ["1", 0, 0, 0, 0]),
            (1, False, [0, 0, 0, 0, 0]),
            (1, False, [0, 1, 0, 0, 0]),
            (1, True, [1, 1, 0, 0, 0]),
            (1, True, [1, 0, 1, 0, 0]),
            (3, True, [1, 1, 1, 1, 0]),
            (3, True, [1, 1, 1, 0, 1]),
            # A plausible distribution with the right sum still disagrees
            # with the per-phase reservations before implementation.
            (3, True, [1, 2, 1, 0, 0]),
        )
        for completed, extra_read, counts in cases:
            with self.subTest(completed=completed, counts=counts):
                damaged = Event()
                self.run_serial(draft, verdict, reject=True, extra_read=extra_read)
                self.assertTrue(damaged.is_set())
                used = completed + int(extra_read)
                self.assertEqual(len(self.host.requests), used)
                self.assertEqual(json.loads(self.rows["task"])["callsUsed"], used)

    def assert_missing_roles_block_publication(self, verdict):
        removed = Event()

        class MissingRoles(self.db.RequestHandlerClass):
            def task_write(peer, rows, data):
                result = super().task_write(rows, data)
                task = json.loads(rows["task"])
                if task["reviewState"] == "approved" and not removed.is_set():
                    del task["workerCalls"]
                    rows["task"] = json.dumps(task)
                    removed.set()
                return result

        self.db.RequestHandlerClass = MissingRoles
        self.script(verdict)
        self.invoke(reject=True)
        self.assertTrue(removed.is_set())
        self.assertEqual(json.loads(self.rows["task"])["completed"], 3)
        rows = self.rows["sessions/mission"].splitlines()
        self.assertEqual(sum("taskReport" in json.loads(row) for row in rows), 3)

    def assert_public_resume_rejected(self, verdict):
        checkpoints = {}

        class CaptureCheckpoints(self.db.RequestHandlerClass):
            def task_write(peer, rows, data):
                result = super().task_write(rows, data)
                task = json.loads(rows["task"])
                if result == "saved" and task["status"] == "running" and not task["active"]:
                    if task["completed"] == 1:
                        checkpoints["planned"] = rows.copy()
                    if task.get("staged") == task["completed"] + 1:
                        checkpoints["staged"] = rows.copy()
                    if task["reviewState"] == "approved":
                        checkpoints["approved"] = rows.copy()
                return result

        self.db.RequestHandlerClass = CaptureCheckpoints
        self.script(verdict)
        receipt = self.invoke()
        self.assertEqual(set(checkpoints), {"planned", "staged", "approved"})
        # Older records only know a combined implementation and review total.
        legacy = json.loads(checkpoints["approved"]["task"])
        del legacy["workerUsage"]
        checkpoints["legacy"] = dict(checkpoints["approved"], task=json.dumps(legacy))
        # Keep the pairing online. The public route must reject a private
        # checkpoint even when the ordinary model and review guards pass.
        self.host.script.put((dict(ok=False), False))
        EngineFixture.launch(self, "me")
        for name, saved in checkpoints.items():
            with self.subTest(checkpoint=name):
                self.rows.clear()
                self.rows.update(saved)
                task = self.api("taskStatus")
                self.assertEqual(task["runId"], receipt["task"]["runId"])
                self.assertEqual(task["status"], "interrupted")
                if name == "legacy":
                    self.assertNotIn("workerUsage", task)
                else:
                    self.assert_worker_usage(task)
                self.api("taskResume", runId=task["runId"], completed=task["completed"],
                         reviewKey=task["reviewKey"], reject=True)
                self.assertEqual(self.rows, saved)
                self.assertEqual(len(self.host.requests), receipt["task"]["callsUsed"])

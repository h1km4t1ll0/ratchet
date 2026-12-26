"""Exercise two read-only task phases with independently held provider replies."""

import json
import os
import re
import time
import unittest
from queue import Empty, Queue
from threading import Event

from background_tasks import GOAL, OTHER, EngineFixture, Peer, tool


ROOT = "Inventory is ready."
PLAN = f"1. Plan\n2. Inspect code [after 1]\n3. Inspect docs [after 1]\n4. Review\n\n{ROOT}"
A = "The code covers retries."
B = "The manual omits retries."
FINAL = "Update the manual."


class Reply:
    def __init__(self, value, tokens, hold):
        self.value, self.tokens = value, tokens
        self.started, self.release, self.finished = Event(), Event(), Event()
        self.request = None
        if not hold:
            self.release.set()


class PhasePeer(Peer):
    def do_POST(self):
        if self.path != "/model":
            return super().do_POST()
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        # A tool follow-up still contains the original user prompt. Never
        # assign replies by which of the two HTTP connections arrived first.
        phase = 0
        for row in request["messages"]:
            if row["role"] == "user":
                match = re.search(r"Read-only task · phase (\d+) of \d+", row["content"])
                if match:
                    phase = int(match[1])
        self.server.requests.append(phase)
        try:
            reply = self.server.scripts[phase].get_nowait()
        except (KeyError, Empty):
            self.server.unexpected.append(f"unscripted model request for phase {phase}")
            return self.respond({}, 503)
        reply.request = request
        reply.started.set()
        try:
            if not reply.release.wait(24):
                self.server.unexpected.append(f"phase {phase} barrier timed out")
                return self.respond({}, 503)
            if reply.value is None:
                return self.respond({}, 503)
            choice = dict(message=dict(content=reply.value)) if isinstance(reply.value, str) else reply.value
            self.respond(dict(choices=[choice], usage=dict(total_tokens=reply.tokens)))
        finally:
            reply.finished.set()


class ParallelTasks(EngineFixture):
    def setUp(self):
        super().setUp()
        self.db.RequestHandlerClass = PhasePeer
        self.db.scripts = {}

    def script(self, phase, value, tokens, hold=False):
        reply = Reply(value, tokens, hold)
        self.addCleanup(reply.release.set)
        self.db.scripts.setdefault(phase, Queue()).put(reply)
        return reply

    def progress(self, **expected):
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            task = self.api("taskStatus")
            if all(task.get(k) == v for k, v in expected.items()):
                return task
            time.sleep(0.05)
        self.fail(f"Expected {expected}, got {task}")

    def assert_usage(self, task, completed, calls, metered, tokens):
        self.assertEqual((task["completed"], task["callsUsed"]), (completed, calls))
        self.assertEqual((task["meteredCalls"], task["reportedTokens"]), (metered, tokens))
        self.assertNotIn("evidence", task)

    def start_pair(self, left, right, limit, plan=PLAN, partner=3):
        self.script(1, plan, 7)
        task = self.api("taskStart", id="notes", prompt=GOAL, phases=partner + 1,
                        parallelism=2, callLimit=limit)
        self.assertTrue(left.started.wait(6), "phase 2 never reached the provider")
        self.assertTrue(right.started.wait(6), "independent phase waited for phase 2 to finish")
        live = self.api("taskStatus")
        self.assertEqual((live["status"], live["parallelism"], live["partner"]), ("running", 2, partner))
        self.assert_usage(live, 1, 3, 1, 7)
        self.assertEqual(self.replies(), [plan])
        self.assertCountEqual(self.db.requests, [1, 2, partner])
        for reply, own, sibling in (
            (left, "Inspect code", "Inspect docs"), (right, "Inspect docs", "Inspect code")
        ):
            text = str(reply.request["messages"])
            self.assertIn(GOAL, text)
            self.assertIn(ROOT, text)
            self.assertIn(own, text)
            self.assertNotIn(sibling, text)
        return task["runId"]

    def assert_reports(self, run, reports):
        rows = self.api("messages", id="notes")
        replies = [row for row in rows if row["role"] == "assistant"]
        self.assertEqual([row["content"] for row in replies], reports)
        self.assertEqual([(row["taskReport"], row["base"]) for row in replies],
                         [(run, i) for i in range(len(reports))])
        return rows

    def test_out_of_order_reads_publish_traces_and_reports_in_phase_order(self):
        (self.root / "workspace" / "code.txt").write_text("code-marker-314")
        (self.root / "workspace" / "docs.txt").write_text("docs-marker-271")
        left = self.script(2, tool("read", path="code.txt"), 11, hold=True)
        right = self.script(3, tool("read", path="docs.txt"), 13, hold=True)
        code = self.script(2, A, 19)
        docs = self.script(3, B, 17)
        final = self.script(4, FINAL, 23)
        run = self.start_pair(left, right, 6)
        for reply in (left, right):
            tools = [item["function"]["name"] for item in reply.request["tools"]]
            self.assertIn("read", tools)
            self.assertNotIn("write", tools)
        right.release.set()
        staged = self.progress(staged=3)
        self.assert_usage(staged, 1, 4, 3, 37)
        self.assertNotIn(B, str(staged))
        visible = self.assert_reports(run, [PLAN])
        self.assertNotIn(3, [row["phase"] for row in visible if row.get("taskRun") == run])
        self.assertNotIn("docs.txt", str(visible))
        self.assertNotIn("docs-marker-271", str(visible))
        self.assertFalse(final.started.is_set())
        left.release.set()
        done = self.wait_for("completed")
        self.assert_usage(done, 4, 6, 6, 90)
        self.assertFalse(done.get("partner"))
        self.assertFalse(done.get("staged"))
        rows = self.assert_reports(run, [PLAN, A, B, FINAL])
        self.assertEqual([row["phase"] for row in rows if row.get("taskRun") == run], [1, 2, 3, 4])
        self.assertEqual([row["role"] for row in rows], [
            "user", "assistant", "user", "action", "observation", "assistant",
            "user", "action", "observation", "assistant", "user", "assistant"])
        for index, result, path, own, sibling in (
            (3, code, "code.txt", "code-marker-314", "docs-marker-271"),
            (7, docs, "docs.txt", "docs-marker-271", "code-marker-314"),
        ):
            self.assertEqual(json.loads(rows[index]["content"])["path"], path)
            self.assertIn(own, rows[index + 1]["content"])
            self.assertIn(own, str(result.request["messages"]))
            self.assertNotIn(sibling, str(result.request["messages"]))
            self.assertNotIn("tools", result.request)
        prompt = final.request["messages"][-1]["content"]
        for finding in (ROOT, A, B):
            self.assertIn(finding, prompt)
        self.assertNotIn("-marker-", prompt)
        self.assertNotIn("tools", final.request)

    def recover_staged(self, crash):
        left = self.script(2, "Lost reply." if crash else None, 41, hold=True)
        right = self.script(3, B, 13, hold=True)
        run = self.start_pair(left, right, 5)
        right.release.set()
        self.assert_usage(self.progress(staged=3), 1, 3, 2, 20)
        if crash:
            self.process.kill()
            self.process.wait(timeout=5)
            left.release.set()
            self.launch()
            paused = self.wait_for("interrupted")
        else:
            left.release.set()
            paused = self.wait_for("failed")
            self.assertTrue(paused["error"])
        self.assert_released(time.monotonic())
        self.assertEqual(paused["staged"], 3)
        self.assert_usage(paused, 1, 3, 2, 20)
        self.assertEqual(self.replies(), [PLAN])
        self.api("taskResume", runId=run, completed=2, reject=True)
        self.assertCountEqual(self.db.requests, [1, 2, 3])
        retry = self.script(2, A, 17)
        final = self.script(4, FINAL, 23)
        resumed = self.api("taskResume", runId=run, completed=1, parallelism=1, staged=0, callsUsed=0)
        self.assertEqual((resumed["parallelism"], resumed["staged"]), (2, 3))
        done = self.wait_for("completed")
        self.assert_usage(done, 4, 5, 4, 60)
        self.assertEqual(done["callLimit"], 5)
        self.assertEqual(self.db.requests[3:], [2, 4])
        self.assertNotIn(B, str(retry.request["messages"]))
        self.assertNotIn("tools", retry.request)
        self.assertIn(B, final.request["messages"][-1]["content"])
        self.assert_reports(run, [PLAN, A, B, FINAL])

    def test_restart_retries_only_the_unconfirmed_phase(self):
        self.recover_staged(crash=True)

    def test_dead_partner_without_a_report_does_not_reduce_the_resume_budget(self):
        left = self.script(2, A, 11, hold=True)
        right = self.script(3, B, 13, hold=True)
        run = self.start_pair(left, right, 5)
        self.process.kill()
        self.process.wait(timeout=5)
        left.release.set()
        right.release.set()
        self.launch()
        paused = self.wait_for("interrupted")
        self.assert_usage(paused, 1, 3, 1, 7)
        self.assertFalse(paused.get("staged"))
        # Two remaining calls cannot pay for three unfinished phases.
        self.api("taskResume", runId=run, completed=1, reject=True)
        self.assertEqual(self.api("taskStatus"), paused)
        self.assertCountEqual(self.db.requests, [1, 2, 3])
        self.assert_reports(run, [PLAN])

    def test_corrupt_staged_report_cannot_publish_or_spend_another_call(self):
        (self.root / "workspace" / "docs.txt").write_text("Buffered manual lookup.")
        left = self.script(2, "Lost reply.", 41, hold=True)
        right = self.script(3, tool("read", path="docs.txt"), 13, hold=True)
        self.script(3, B, 17)
        run = self.start_pair(left, right, 6)
        right.release.set()
        self.assert_usage(self.progress(staged=3), 1, 4, 3, 37)
        self.process.kill()
        self.process.wait(timeout=5)
        left.release.set()
        records = self.db.records["test"]
        original, history = records["task"], records["sessions/notes"]
        snapshot = json.loads(original)
        held = snapshot["held"]
        self.assertEqual((held["run"], held["first"], held["phase"], held["report"]), (run, 2, 3, B))
        action, observation = held["trace"]
        self.assertEqual((action["role"], observation["role"]), ("action", "observation"))
        cases = {
            "wrong run": dict(held=dict(held, run="other")),
            "wrong origin": dict(held=dict(held, first=3)),
            "final phase": dict(staged=4, held=dict(held, phase=4)),
            "mismatched phase": dict(staged=2),
            "still running": dict(partner=3),
        }
        for role in ("user", "assistant"):
            cases[role] = dict(held=dict(held, trace=[dict(action, role=role), observation]))
        self.launch("me")
        for name, changes in cases.items():
            with self.subTest(case=name):
                broken = json.dumps(dict(snapshot, **changes))
                records["task"] = broken
                self.api("taskStatus", reject=True)
                self.api("taskResume", runId=run, completed=1, reject=True)
                self.assertEqual(records["task"], broken)
                self.assertEqual(records["sessions/notes"], history)
                self.assertEqual(len(self.db.requests), 4)

        # With the exact checkpoint restored the same resume must work.
        records["task"] = original
        paused = self.wait_for("interrupted")
        self.assertNotIn("held", paused)
        self.assertEqual(paused["staged"], 3)
        self.script(2, A, 19)
        self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=1)
        self.assert_usage(self.wait_for("completed"), 4, 6, 5, 79)
        self.assertEqual(self.db.requests[4:], [2, 4])
        rows = self.assert_reports(run, [PLAN, A, B, FINAL])
        self.assertEqual([row["content"] for row in rows if row["role"] == "observation"],
                         ["Buffered manual lookup."])

    def test_restart_after_primary_append_preserves_both_answers(self):
        left = self.script(2, A, 11, hold=True)
        right = self.script(3, B, 13, hold=True)
        run = self.start_pair(left, right, 4)
        right.release.set()
        self.assert_usage(self.progress(staged=3), 1, 3, 2, 20)
        saved, release = Event(), Event()
        self.db.pause_report = A, saved, release
        try:
            left.release.set()
            self.assertTrue(saved.wait(6), "primary answer was never appended")
            self.assert_reports(run, [PLAN, A])
            self.assert_usage(self.api("taskStatus"), 1, 3, 3, 31)
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            release.set()
        self.launch()
        recovered = self.wait_for("interrupted")
        self.assert_usage(recovered, 2, 3, 3, 31)
        self.assertEqual(recovered["staged"], 3)
        self.assert_reports(run, [PLAN, A])
        self.api("taskResume", runId=run, completed=1, reject=True)
        self.assertCountEqual(self.db.requests, [1, 2, 3])
        self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_usage(self.wait_for("completed"), 4, 4, 4, 54)
        self.assertEqual(self.db.requests[3:], [4])
        self.assert_reports(run, [PLAN, A, B, FINAL])

    def test_lost_publication_ack_never_replays_a_staged_tool_trace(self):
        committed, release = Event(), Event()
        publications = []
        captures = []

        class PausedPeer(PhasePeer):
            def task_publish(self, rows, data):
                prior = rows["task"]
                verdict = super().task_publish(rows, data)
                publications.append(verdict)
                if verdict == "saved":
                    captures.append((prior, data["k"], data["v"]))
                    # The transaction is visible but the worker still has
                    # no acknowledgement and cannot begin final review.
                    committed.set()
                    if not release.wait(12):
                        self.server.unexpected.append("publication acknowledgement timed out")
                return verdict

        self.db.RequestHandlerClass = PausedPeer
        text = 'Manual lookup.\nThe "retry" entry is missing.'
        (self.root / "workspace" / "docs.txt").write_text(text)
        left = self.script(2, A, 11, hold=True)
        right = self.script(3, tool("read", path="docs.txt"), 13, hold=True)
        self.script(3, B, 17)
        run = self.start_pair(left, right, 6)
        right.release.set()
        self.assert_usage(self.progress(staged=3), 1, 4, 3, 37)
        try:
            left.release.set()
            self.assertTrue(committed.wait(6), "no atomic publication of the staged phase")
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            release.set()
        saved = json.loads(self.db.records["test"]["task"])
        self.assertEqual((saved["completed"], saved["evidence"]), (3, [ROOT, A, B]))
        self.assertNotIn("held", saved)
        self.assertNotIn("staged", saved)
        self.launch()
        paused = self.wait_for("interrupted")
        self.assert_usage(paused, 3, 4, 4, 48)
        rows = self.assert_reports(run, [PLAN, A, B])
        self.assertEqual([row["role"] for row in rows[-4:]], ["user", "action", "observation", "assistant"])
        self.assertEqual(rows[-4]["phase"], 3)
        self.assertEqual(json.loads(rows[-3]["content"])["path"], "docs.txt")
        self.assertEqual(rows[-2]["content"], text)
        self.api("taskResume", runId=run, completed=2, reject=True)
        self.assertCountEqual(self.db.requests, [1, 2, 3, 3])
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=3)
        self.assert_usage(self.wait_for("completed"), 4, 5, 5, 71)
        self.assertIn(B, final.request["messages"][-1]["content"])
        self.assertEqual(self.db.requests[4:], [4])
        self.assertEqual(publications, ["saved"])
        after = self.assert_reports(run, [PLAN, A, B, FINAL])
        self.assertEqual(after[:-2], rows)
        self.assertEqual([row["role"] for row in after].count("action"), 1)
        self.assertEqual([row["role"] for row in after].count("observation"), 1)
        if os.environ.get("RATCHET_TEST_CAPTURE") == "1":
            # Only these synthetic records cross into the throwaway SQL
            # container. Hex encoding preserves every newline and escape.
            prior, key, batch = captures[0]
            print(prior.encode().hex(), key, batch.encode().hex(), sep="\t")

    def test_failed_first_worker_preserves_the_saved_partner(self):
        self.recover_staged(crash=False)

    def test_replacement_must_acknowledge_unpublished_progress(self):
        left = self.script(2, None, 0, hold=True)
        right = self.script(3, B, 13, hold=True)
        run = self.start_pair(left, right, 4)
        right.release.set()
        self.progress(staged=3)
        left.release.set()
        self.wait_for("failed")
        self.assert_released(time.monotonic())
        # Another tab may have reviewed the same run and published count
        # before the second worker saved its report during a retry.
        request = dict(id="notes", prompt=GOAL, phases=2, runId=run, completed=1)
        for stale in ({}, dict(staged=0), dict(staged=2), dict(staged="3")):
            self.api("taskStart", reject=True, **request, **stale)
            self.assertEqual(self.api("taskStatus")["staged"], 3)
        self.assertCountEqual(self.db.requests, [1, 2, 3])
        self.script(1, A, 11)
        self.script(2, FINAL, 23)
        replacement = self.api("taskStart", **request, staged=3)
        self.assertNotEqual(run, replacement["runId"])
        self.wait_for("completed")
        self.assertEqual(self.replies(), [PLAN, A, FINAL])

    def test_failed_partner_preserves_the_completed_prefix(self):
        left = self.script(2, A, 11, hold=True)
        right = self.script(3, None, 0, hold=True)
        run = self.start_pair(left, right, 5)
        left.release.set()
        self.progress(meteredCalls=2)
        right.release.set()
        failed = self.wait_for("failed")
        self.assert_usage(failed, 2, 3, 2, 18)
        self.assertTrue(failed["error"])
        self.assertFalse(failed.get("staged"))
        rows = self.assert_reports(run, [PLAN, A])
        self.assertNotIn(3, [row["phase"] for row in rows if row.get("taskRun") == run])
        self.assert_released(time.monotonic())
        retry = self.script(3, B, 13)
        self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_usage(self.wait_for("completed"), 4, 5, 4, 54)
        self.assertEqual(self.db.requests[3:], [3, 4])
        self.assertNotIn(A, str(retry.request["messages"]))
        self.assert_reports(run, [PLAN, A, B, FINAL])

    def test_stop_releases_both_workers_before_either_provider_replies(self):
        left = self.script(2, A, 11, hold=True)
        right = self.script(3, B, 13, hold=True)
        run = self.start_pair(left, right, 4)
        self.assertIsNone(self.api("taskStatus", OTHER))
        self.api("taskStop", OTHER, runId=run, reject=True)
        self.api("stop", reject=True)
        self.assertEqual(self.api("taskStop", runId=run)["status"], "stopping")
        stopped = self.wait_for("stopped", timeout=4)
        self.assert_released(time.monotonic())
        self.assert_usage(stopped, 1, 3, 1, 7)
        for reply in (left, right):
            self.assertNotIn("tools", reply.request)
            self.assertFalse(reply.finished.is_set())
            reply.release.set()
            self.assertTrue(reply.finished.wait(3))
        self.api("taskResume", runId=run, completed=1, callLimit=8, reject=True)
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assert_reports(run, [PLAN])
        self.assertCountEqual(self.db.requests, [1, 2, 3])

    def test_ready_partner_can_skip_a_blocked_intermediate_phase(self):
        plan = ("1. Plan\n2. Inspect code [after 1]\n3. Check code [after 2]\n"
                f"4. Inspect docs [after 1]\n5. Review\n\n{ROOT}")
        left = self.script(2, A, 11, hold=True)
        right = self.script(4, B, 13, hold=True)
        check = self.script(3, "Confirmed retries.", 17)
        final = self.script(5, FINAL, 23)
        run = self.start_pair(left, right, 5, plan=plan, partner=4)
        right.release.set()
        self.assert_usage(self.progress(staged=4), 1, 3, 2, 20)
        self.assertFalse(check.started.is_set())
        left.release.set()
        self.assert_usage(self.wait_for("completed"), 5, 5, 5, 71)
        self.assertEqual(self.db.requests[3:], [3, 5])
        self.assertIn(A, str(check.request["messages"]))
        self.assertNotIn(B, str(check.request["messages"]))
        self.assertIn(B, str(final.request["messages"]))
        self.assert_reports(run, [plan, A, "Confirmed retries.", B, FINAL])

    def test_parallelism_requires_explicit_opt_in_and_ready_inputs(self):
        fields = dict(id="notes", prompt=GOAL, phases=4, callLimit=4)
        for value in (0, 3, "2", True):
            self.api("taskStart", **fields, parallelism=value, reject=True)
        self.assertIsNone(self.api("taskStatus"))
        sequential = PLAN.replace("Inspect docs [after 1]", "Inspect docs [after 2]")
        for plan, options in ((PLAN, {}), (sequential, dict(parallelism=2))):
            with self.subTest(options=options):
                self.script(1, plan, 7)
                left = self.script(2, A, 11, hold=True)
                right = self.script(3, B, 13, hold=True)
                self.script(4, FINAL, 23)
                self.api("taskStart", **fields, **options)
                self.assertTrue(left.started.wait(6))
                active = self.api("taskStatus")
                self.assertEqual(active["parallelism"], options.get("parallelism", 1))
                self.assertFalse(active.get("partner"))
                self.assertFalse(right.started.is_set())
                left.release.set()
                self.assertTrue(right.started.wait(6))
                self.assertEqual(self.api("taskStatus")["completed"], 2)
                self.assertEqual(A in str(right.request["messages"]), bool(options))
                right.release.set()
                self.assert_usage(self.wait_for("completed"), 4, 4, 4, 54)
                self.assert_released(time.monotonic())
        self.assertEqual(self.db.requests, [1, 2, 3, 4] * 2)


if __name__ == "__main__":
    unittest.main()

"""Exercise a live worker's reads between phases using the isolated HTTP engine."""

import fcntl
import json
import time
import unittest
from threading import Event

import task_parallel as parallel
import task_restart as fixture


class Outage:
    """Arm faults only after a specific write has actually committed."""

    def __init__(self, faults, *, match=None, replace=None, lose_ack=False, key="task"):
        self.match = match or dict(status="running", completed=1, active=0)
        self.key = key
        self.faults = faults
        self.replace = replace
        self.lose_ack = lose_ack
        self.snapshot = None
        self.reads = []
        self.writes = []
        self.saved = Event()
        self.last_fault = Event()
        self.recovered = Event()


class IdlePeer(fixture.RestartPeer):
    def task_write(self, rows, data):
        return self.observe(rows, data, super().task_write(rows, data))

    def commit_report(self, rows, data, final):
        return self.observe(rows, data, super().commit_report(rows, data, final))

    def observe(self, rows, data, result):
        outage = self.server.outage
        if not outage or data["ns"] != "test":
            return result
        task = json.loads(data["v"].split("\n", 1)[0])
        if outage.snapshot is not None:
            outage.writes.append((len(outage.reads), data["k"], task))
        if result == "saved" and outage.snapshot is None and outage.match.items() <= task.items():
            outage.snapshot = rows.copy()
            outage.saved.set()
            if outage.lose_ack:
                self.failure = 503
        return result

    def read_record(self, rows, data):
        outage = self.server.outage
        if not outage or outage.snapshot is None or data["ns"] != "test" or data["k"] != outage.key:
            return super().read_record(rows, data)
        with self.server.task_lock:
            index = len(outage.reads)
            outage.reads.append((time.monotonic(), rows.copy(), len(self.server.requests)))
            if index < len(outage.faults):
                fault = outage.faults[index]
                if index + 1 == len(outage.faults):
                    outage.last_fault.set()
                if isinstance(fault, str):
                    return fault
                self.failure = fault
            elif index == len(outage.faults):
                if outage.replace:
                    replacement = outage.replace(json.loads(rows["task"]))
                    rows["task"] = json.dumps(replacement)
                outage.recovered.set()
            return super().read_record(rows, data)

    def respond(self, obj, code=200, pause=None):
        if getattr(self, "failure", None):
            return super().respond({}, self.failure)
        return super().respond(obj, code, pause)


class ParallelPeer(parallel.PhasePeer, IdlePeer):
    """Keep the original phase-based provider routing for parallel callers."""


class TaskIdle(fixture.RestartFixture):
    def start(self, outage, *, automatic=True, answers=(), **options):
        self.db.outage = outage
        self.db.RequestHandlerClass = IdlePeer
        self.answer(fixture.FIRST)
        for answer in answers:
            self.answer(answer)
        request = dict(fixture.CHAT, callLimit=2)
        if automatic:
            request["autoResume"] = 1
        request.update(options)
        started = self.api("taskStart", **request)
        self.assertTrue(outage.saved.wait(8), "Missing the checkpoint that arms the outage")
        saved = json.loads(outage.snapshot["task"])
        self.assertEqual(saved["runId"], started["runId"])
        self.assertEqual(saved["callsUsed"], 1)
        return saved

    def take_lock(self, handle, timeout):
        until = time.monotonic() + timeout
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return
            except BlockingIOError:
                self.assertLess(time.monotonic(), until, f"Worker retained {handle.name}")
                time.sleep(0.025)

    def wait_for_exit(self, timeout=8):
        # A status poll would issue its own get(task) and could consume a
        # scripted failure or recover a report before we inspect the row.
        with (self.root / ".ratchet/default-task_owner").open("r") as owner:
            self.take_lock(owner, timeout)
        self.db.outage = None

    def assert_quiet(self, outage, count):
        self.assertGreaterEqual(len(outage.reads), count)
        calls = json.loads(outage.snapshot["task"])["callsUsed"]
        for _, rows, requests in outage.reads[:count]:
            self.assertEqual(rows, outage.snapshot)
            self.assertEqual(requests, calls)
        for reads, _, _ in outage.writes:
            self.assertGreaterEqual(reads, count, "Attempted a write during the read outage")

    def assert_backoff(self, outage):
        times = [entry[0] for entry in outage.reads[:6]]
        self.assertEqual(len(times), 6)
        # Allow scheduling delays, but reject a tight loop or fixed short delay.
        for start, end, gap in zip(times, times[1:], (0.25, 0.5, 1, 2, 4)):
            self.assertGreaterEqual(end - start, gap * 0.8)

    def assert_interrupted(self, saved):
        task = self.api("taskStatus")
        self.assertEqual((task["status"], task["runId"]), ("interrupted", saved["runId"]))
        self.assertEqual((task["completed"], task["callsUsed"]), (1, 1))
        self.assertEqual(task["phaseUsage"], saved["phaseUsage"])
        self.assertEqual(self.api("state")["task"], task)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_five_consecutive_503s_recover_from_the_acknowledged_checkpoint_once(self):
        outage = Outage([503] * 5)
        saved = self.start(outage, answers=[fixture.FINAL])
        self.wait_for_exit(timeout=18)
        self.assert_quiet(outage, 6)
        self.assert_backoff(outage)
        self.assertTrue(outage.writes)
        reads, expected, active = outage.writes[0]
        self.assertEqual((reads, expected, active["active"]), (6, saved["revision"], 1))
        for key in ("runId", "resumeOwner", "completed", "callsUsed", "phaseUsage", "evidence"):
            self.assertEqual(active[key], saved[key], key)
        done = self.api("taskStatus")
        self.assert_public(done)
        self.assertEqual((done["status"], done["runId"]), ("completed", saved["runId"]))
        self.assertEqual((done["completed"], done["callsUsed"]), (2, 2))
        self.assertEqual([phase["callsUsed"] for phase in done["phaseUsage"]], [1, 1])
        self.assertEqual(len(self.db.requests), 2)
        self.assertIn(fixture.FIRST, str(self.db.requests[-1]["messages"]))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        rows = self.api("messages", id="notes")
        self.assertEqual([r["phase"] for r in rows if r.get("taskRun") == saved["runId"]], [1, 2])

    def test_sixth_503_ends_the_worker_and_preserves_a_manual_resume(self):
        outage = Outage([503] * 6)
        saved = self.start(outage)
        self.wait_for_exit(timeout=18)
        self.assertEqual(len(outage.reads), 6)
        self.assert_quiet(outage, 6)
        self.assert_backoff(outage)
        self.assertEqual(outage.writes, [])
        self.assert_interrupted(saved)
        self.assertEqual(self.rows, outage.snapshot)
        self.manual_finish(saved)

    def test_review_checkpoint_gets_a_fresh_retry_budget_and_the_saved_draft(self):
        first = Outage([503] * 3)
        checking = Outage([503] * 3, match=dict(status="running", active=0, reviewState="checking"))
        self.db.outage = first
        self.db.RequestHandlerClass = IdlePeer
        self.answer(fixture.FIRST)
        drafting, release = self.answer(fixture.FINAL, hold=True)
        self.answer("PASS\nThe inventory supports the count.")
        run = self.api("taskStart", **fixture.CHAT, autoResume=1, review=1, callLimit=3)["runId"]
        try:
            self.assertTrue(drafting.wait(8), "Drafting never started")
            self.assert_quiet(first, 4)
            self.db.outage = checking
        finally:
            release.set()
        self.assertTrue(checking.saved.wait(8))
        self.wait_for_exit()
        self.assert_quiet(checking, 4)
        saved = json.loads(checking.snapshot["task"])
        self.assertEqual((saved["reviewDraft"], saved["callsUsed"]), (fixture.FINAL, 2))
        self.assertEqual(checking.writes[0][1], saved["revision"])
        done = self.api("taskStatus")
        self.assertEqual((done["runId"], done["status"], done["reviewState"]), (run, "completed", "approved"))
        self.assertEqual(len(self.db.requests), 3)
        reviewer = str(self.db.requests[-1]["messages"])
        self.assertIn("independent reviewer", reviewer)
        self.assertIn(fixture.FINAL, reviewer)
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])

    def test_read_after_staged_publication_cannot_replay_either_researcher(self):
        outage = Outage([503], match=dict(status="running", active=0, completed=3))
        self.db.outage = outage
        self.db.RequestHandlerClass = ParallelPeer
        self.db.scripts = {}
        reports = [parallel.PLAN, parallel.A, parallel.B, parallel.FINAL]
        for phase, answer in enumerate(reports, 1):
            parallel.ParallelTasks.script(self, phase, answer, phase * 7)
        request = dict(fixture.CHAT, phases=4, parallelism=2, callLimit=4, autoResume=1)
        run = self.api("taskStart", **request)["runId"]
        self.assertTrue(outage.saved.wait(8))
        self.wait_for_exit()
        self.assertTrue(self.db.published.is_set())
        self.assert_quiet(outage, 2)
        saved = json.loads(outage.snapshot["task"])
        self.assertEqual((saved["callsUsed"], saved["reportedTokens"]), (3, 42))
        self.assertEqual(outage.writes[0][1], saved["revision"])
        done = self.api("taskStatus")
        self.assertEqual((done["runId"], done["status"], done["callsUsed"]), (run, "completed", 4))
        self.assertEqual(done["reportedTokens"], 70)
        self.assertCountEqual(self.db.requests, [1, 2, 3, 4])
        self.assertEqual(self.db.requests[-1], 4)
        self.assertEqual(self.replies(), reports)

    def test_stop_during_backoff_prevents_the_next_reservation(self):
        outage = Outage([503] * 5)
        saved = self.start(outage)
        self.assertTrue(outage.last_fault.wait(10), "Worker gave up before the fifth failure")
        # Allow the peer's 503 to reach the worker. A different user of
        # the workspace can now take its real lock and keep it through Stop.
        with (self.root / ".ratchet/default-lock").open("r") as workspace:
            self.take_lock(workspace, timeout=2)
            stopping = self.api("taskStop", runId=saved["runId"])
        self.assertEqual((stopping["status"], stopping["callsUsed"]), ("stopping", 1))
        self.wait_for_exit()
        self.assert_quiet(outage, 5)
        self.assertEqual([record["status"] for _, _, record in outage.writes], ["stopping", "stopped"])
        stopped = self.api("taskStatus")
        self.assertEqual((stopped["status"], stopped["completed"], stopped["callsUsed"]), ("stopped", 1, 1))
        self.assertEqual(stopped["phaseUsage"], saved["phaseUsage"])
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)
        self.manual_finish(saved)

    def test_observation_wait_keeps_the_original_report_deadline(self):
        outage = Outage([503, 503])
        saved = self.start(outage, phases=3, callLimit=3, intervalMinutes=1)
        self.assertTrue(outage.recovered.wait(8), "Observation worker did not reread its checkpoint")
        self.assert_quiet(outage, 3)
        self.assertEqual(outage.writes, [])
        self.db.outage = None
        report = json.loads(self.rows["sessions/notes"].splitlines()[-1])
        due = report["time"] + 60_000
        self.assertEqual((saved["lastReportAt"], saved["nextPhaseAt"]), (report["time"], due))
        task = self.api("taskStatus")
        self.assertEqual((task["status"], task["waitingForPhase"], task["nextPhaseAt"]), ("running", 1, due))
        self.assertEqual(self.api("state")["task"], task)
        self.assertEqual(self.rows, outage.snapshot)
        self.api("taskStop", runId=saved["runId"])
        self.wait_for_exit()
        stopped = self.api("taskStatus")
        self.assertEqual((stopped["status"], stopped["nextPhaseAt"], stopped["callsUsed"]), ("stopped", due, 1))
        self.assertEqual(len(self.db.requests), 1)

    def assert_abandoned(self, faults, *, automatic=True, **options):
        outage = Outage(faults, **options)
        saved = self.start(outage, automatic=automatic)
        self.wait_for_exit()
        self.assertEqual(len(outage.reads), len(faults))
        self.assertEqual(outage.writes, [])
        self.assert_interrupted(saved)
        self.assertEqual(self.rows, outage.snapshot)

    def test_worker_without_opt_in_never_retries_a_503(self):
        self.assert_abandoned([503], automatic=False)

    def test_forbidden_read_is_terminal(self):
        self.assert_abandoned([403])

    def test_title_lookup_503_does_not_repeat_the_read_or_phase(self):
        self.assert_abandoned([503], key="titles/notes")

    def test_a_missing_record_ends_the_retry_sequence(self):
        self.assert_abandoned([503, ""])

    def test_a_malformed_record_is_not_a_transient_outage(self):
        self.assert_abandoned(["{"])

    def test_lost_ack_of_a_committed_checkpoint_cannot_trigger_a_retry(self):
        self.assert_abandoned([], lose_ack=True)

    def assert_changed(self, field, faults):
        def replace(saved):
            saved[field] = "a" * 32 if saved[field] != "a" * 32 else "b" * 32
            return saved

        outage = Outage(faults, replace=replace)
        saved = self.start(outage)
        self.wait_for_exit()
        self.assertEqual(len(outage.reads), len(faults) + 1)
        self.assertEqual(outage.writes, [])
        changed = replace(saved.copy())
        self.assert_interrupted(changed)
        self.assertEqual(self.rows, dict(outage.snapshot, task=json.dumps(changed)))

    def test_first_healthy_read_cannot_adopt_an_unacknowledged_revision(self):
        self.assert_changed("revision", [])

    def test_recovered_read_cannot_adopt_a_new_revision_of_the_same_run_and_claim(self):
        self.assert_changed("revision", [503])

    def test_recovered_read_must_still_match_the_run(self):
        self.assert_changed("runId", [503])

    def test_recovered_read_must_still_match_the_owner(self):
        self.assert_changed("resumeOwner", [503])

    def test_post_reservation_read_failure_after_a_reply_is_never_retried(self):
        # This provider omits usage, so the first task read after the
        # reservation is the one that would checkpoint the appended reply.
        outage = Outage([503], match=dict(status="running", completed=0, active=1, callsUsed=1))
        saved = self.start(outage)
        self.wait_for_exit()
        self.assertEqual(len(outage.reads), 1)
        _, rows, requests = outage.reads[0]
        self.assertEqual(requests, 1)
        self.assertEqual(json.loads(rows["sessions/notes"].splitlines()[-1])["content"], fixture.FIRST)
        self.assertEqual(outage.writes, [])
        self.assertEqual(self.rows["task"], outage.snapshot["task"])
        # Only inspection may now advance from the committed chat reply.
        self.assert_interrupted(saved)
        self.assertEqual(json.loads(self.rows["task"])["completed"], 1)
        self.manual_finish(saved)


if __name__ == "__main__":
    unittest.main()

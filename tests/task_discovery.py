"""A transient startup read may recover before the scheduler pins a checkpoint."""

import json
from threading import Event
import unittest

import task_restart as fixture


class DiscoveryPeer(fixture.RestartPeer):
    """Inject failures only in the default tenant's task reads after a real restart."""

    def read_record(self, rows, data):
        if data["ns"] != "test" or data["k"] != "task":
            return super().read_record(rows, data)
        db = self.server
        with db.task_lock:
            db.reads += 1
            number = db.reads
        if number == 2 and db.retry_gate:
            entered, release = db.retry_gate
            entered.set()
            if not release.wait(12):
                db.unexpected.append("Timed out waiting for Stop during discovery")
        with db.task_lock:
            if number in db.replacements:
                rows["task"] = db.replacements[number]
            fault = db.faults.get(number)
            if isinstance(fault, str):
                return fault
            self.failure = fault
            return super().read_record(rows, data)

    def task_write(self, rows, data):
        if data["ns"] == "test":
            db = self.server
            db.writes.append((db.reads, data["k"], json.loads(data["v"])))
            if db.lose_claim and len(db.writes) == 1:
                # Commit normally, then lose the acknowledgement.
                self.failure = 503
        return super().task_write(rows, data)

    def respond(self, obj, code=200, pause=None):
        if getattr(self, "failure", None):
            return super().respond({}, self.failure)
        return super().respond(obj, code, pause)


class TaskDiscovery(fixture.RestartFixture):
    def inject(self, faults, *, replacements=None, lose_claim=False):
        self.db.reads = 0
        self.db.writes = []
        self.db.faults = faults
        self.db.replacements = replacements or {}
        self.db.lose_claim = lose_claim
        self.db.retry_gate = None
        self.db.RequestHandlerClass = DiscoveryPeer

    def assert_idle_scan(self, reads, expected):
        # restart() waits for the next tenant. Count reads before taskStatus
        # or state can issue their own probes of the default task.
        self.restart()
        self.assertEqual(self.db.reads, reads)
        self.assertEqual(self.db.writes, [])
        self.assertEqual(self.rows, expected)
        self.assertEqual(len(self.db.requests), 1)

    def test_first_503_recovers_once_before_a_single_claim(self):
        saved = self.checkpoint()
        entered, _ = self.answer(fixture.FINAL)
        self.inject({1: 503})
        self.restart()
        self.assertTrue(entered.wait(8), "No automatic second phase")
        done = self.wait_for("completed")
        self.assert_public(done)
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (saved["runId"], 2, 2))
        # Exactly two discovery reads and one admission read precede the claim.
        claims = [(reads, expected, task) for reads, expected, task in self.db.writes
                  if task["status"] == "running" and task["completed"] == 1 and not task["active"]]
        self.assertEqual(len(claims), 1)
        reads, expected, claim = claims[0]
        self.assertEqual((reads, expected), (3, saved["revision"]))
        self.assertNotEqual(claim["revision"], saved["revision"])
        self.assertNotEqual(claim["resumeOwner"], saved["resumeOwner"])
        for key in ("runId", "completed", "callsUsed", "callLimit", "reportedTokens", "evidence"):
            self.assertEqual(claim[key], saved[key], key)
        self.assertEqual(len(self.db.requests), 2)
        self.assertIn(fixture.FIRST, str(self.db.requests[-1]["messages"]))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])

    def test_persistent_503_exhausts_one_retry_and_preserves_manual_resume(self):
        saved = self.checkpoint()
        self.inject({1: 503, 2: 503})
        self.assert_idle_scan(2, self.rows.copy())
        self.assertEqual(self.wait_for("interrupted")["runId"], saved["runId"])
        self.manual_finish(saved)

    def test_forbidden_empty_invalid_or_oversized_discovery_never_retries(self):
        self.checkpoint()
        before = self.rows.copy()
        # Whitespace keeps the oversized record otherwise valid JSON.
        oversized = before["task"] + " " * 1572864
        for label, fault in (("forbidden", 403), ("empty", ""), ("malformed", "{"), ("oversized", oversized)):
            with self.subTest(case=label):
                self.inject({1: fault})
                try:
                    self.assert_idle_scan(1, before)
                finally:
                    self.kill()

    def test_admission_503_never_restarts_discovery(self):
        self.checkpoint()
        before = self.rows.copy()
        for faults in ({2: 503}, {1: 503, 3: 503}):
            with self.subTest(faults=faults):
                self.inject(faults)
                try:
                    self.assert_idle_scan(max(faults), before)
                    self.assertEqual(self.wait_for("interrupted")["callsUsed"], 1)
                finally:
                    self.kill()

    def test_stop_while_the_retry_is_in_flight_wins(self):
        saved = self.checkpoint()
        self.inject({1: 503})
        entered, release = self.db.retry_gate = Event(), Event()
        self.db.scanned.clear()
        self.launch("me")
        try:
            self.assertTrue(entered.wait(8), "Missing discovery retry")
            stopped = self.api("taskStop", runId=saved["runId"])
            self.assertEqual((stopped["status"], stopped["callsUsed"]), ("stopped", 1))
        finally:
            release.set()
        self.assertTrue(self.db.scanned.wait(8), "Did not reach the other tenant")
        self.assertEqual([task["status"] for _, _, task in self.db.writes], ["stopped"])
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(len(self.db.requests), 1)

    def test_a_retry_cannot_adopt_a_manual_claim_with_a_lost_ack(self):
        saved = self.checkpoint()
        self.inject({1: 503}, lose_claim=True)
        entered, release = self.db.retry_gate = Event(), Event()
        self.db.scanned.clear()
        self.launch("me")
        try:
            self.assertTrue(entered.wait(8), "Missing discovery retry")
            self.api("taskResume", runId=saved["runId"], completed=1, reject=True)
            claimed = json.loads(self.rows["task"])
            self.assertNotEqual(claimed["revision"], saved["revision"])
            self.assertEqual(self.api("taskStatus")["status"], "interrupted")
        finally:
            release.set()
        self.assertTrue(self.db.scanned.wait(8), "Did not reach the other tenant")
        self.assertEqual(len(self.db.writes), 1)
        self.assertEqual(json.loads(self.rows["task"]), claimed)
        self.assertEqual(self.api("taskStatus")["status"], "interrupted")
        self.assertEqual(len(self.db.requests), 1)
        self.manual_finish(claimed)

    def test_retry_respects_removed_restart_consent(self):
        saved = self.checkpoint()
        for key in ("autoResume", "resumeConfig", "resumeOwner"):
            del saved[key]
        changed = json.dumps(saved)
        self.inject({1: 503}, replacements={2: changed})
        self.assert_idle_scan(2, dict(self.rows, task=changed))
        self.assertNotIn("autoResume", self.wait_for("interrupted"))

    def test_admission_cannot_adopt_a_revision_newer_than_the_retry(self):
        saved = self.checkpoint()
        revision = "0" * 32 if saved["revision"] != "0" * 32 else "1" * 32
        changed = json.dumps(dict(saved, revision=revision))
        self.inject({1: 503}, replacements={3: changed})
        self.assert_idle_scan(3, dict(self.rows, task=changed))
        self.assertEqual(self.wait_for("interrupted")["runId"], saved["runId"])
        self.assertEqual(self.replies(), [fixture.FIRST])

    def test_recovered_read_cannot_replay_an_unacknowledged_claim(self):
        saved = self.checkpoint()
        self.inject({1: 503}, lose_claim=True)
        self.restart()
        self.assertEqual(self.db.reads, 3)
        self.assertEqual(len(self.db.writes), 1)
        _, expected, claim = self.db.writes[0]
        self.assertEqual(expected, saved["revision"])
        self.assertNotEqual(claim["resumeOwner"], saved["resumeOwner"])
        self.assertEqual(json.loads(self.rows["task"]), claim)
        self.assertEqual(self.wait_for("interrupted")["callsUsed"], 1)
        self.assertEqual(len(self.db.requests), 1)
        self.assertEqual(self.replies(), [fixture.FIRST])

    def test_persistent_default_tenant_failure_does_not_skip_the_next_tenant(self):
        saved = self.checkpoint(fixture.OTHER, prompt="Independent inventory.")
        entered, _ = self.answer(fixture.FINAL)
        before = self.rows.copy()
        self.inject({1: 503, 2: 503})
        self.restart()
        self.assertTrue(entered.wait(8), "The other tenant did not resume")
        done = self.wait_for("completed", fixture.OTHER)
        self.assertEqual((done["runId"], done["callsUsed"]), (saved["runId"], 2))
        self.assertEqual(self.replies(fixture.OTHER), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)
        self.assertEqual(self.db.reads, 2)
        self.assertEqual(self.db.writes, [])
        self.assertEqual(self.rows, before)


if __name__ == "__main__":
    unittest.main()

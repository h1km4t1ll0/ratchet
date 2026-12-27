"""Exercise manual task controls while startup is still discovering tenants."""

import fcntl
import json
import time
import unittest
from contextlib import contextmanager
from threading import Event

import task_restart as fixture


class LostResumeAck(fixture.RestartPeer):
    """Commit the first default-tenant write, then lose only its acknowledgement."""

    def task_write(self, rows, data):
        result = super().task_write(rows, data)
        if data["ns"] == "test":
            writes = self.server.default_writes
            writes.append(data["k"])
            self.lost = len(writes) == 1 and result == "saved"
        return result

    def respond(self, obj, code=200, pause=None):
        if getattr(self, "lost", False):
            return super().respond({}, 503)
        return super().respond(obj, code, pause)


class BusyDuringScan(fixture.RestartPeer):
    """Keep the first tenant queued until its manual launch fails before commit."""

    def read_record(self, rows, data):
        if data["ns"] == "test:other" and data["k"] == "task":
            self.server.scanned.set()
            if not self.server.release_scan.wait(12):
                self.server.unexpected.append("Timed out waiting for manual launch")
        return super().read_record(rows, data)

    def task_write(self, rows, data):
        self.server.default_writes.append(data["k"])
        if len(self.server.default_writes) == 1:
            self.refused = True
            return ""
        return super().task_write(rows, data)

    def respond(self, obj, code=200, pause=None):
        if getattr(self, "refused", False):
            return super().respond({}, 503)
        return super().respond(obj, code, pause)


class TaskBootOverlap(fixture.RestartFixture):
    @contextmanager
    def delayed_scan(self):
        self.restart(gated=True)
        try:
            yield
        finally:
            self.db.scan_gate[1].set()
        # Discovery visits the default tenant first. Do not query the other
        # tenant until the scanner has reached it without help from the API.
        self.assertTrue(self.db.scanned.wait(8), "startup scan did not reach the other tenant")

    def lose_resume_ack(self, saved):
        self.db.default_writes = []
        self.db.RequestHandlerClass = LostResumeAck
        calls = len(self.db.requests)
        with self.delayed_scan():
            self.api("taskResume", runId=saved["runId"], completed=1, reject=True)
            claimed = json.loads(self.rows["task"])
            self.assertNotEqual(claimed["revision"], saved["revision"])
            self.assertNotEqual(claimed["resumeOwner"], saved["resumeOwner"])
            self.assertEqual((claimed["status"], claimed["active"], claimed["attempt"]), ("running", 0, ""))
            for key in ("runId", "completed", "callLimit", "callsUsed", "autoResume", "evidence"):
                self.assertEqual(claimed[key], saved[key], key)
            self.assertEqual(len(self.db.requests), calls)
            after = self.rows.copy()
            self.assertEqual(self.api("taskStatus")["status"], "interrupted")
        self.assertEqual(self.db.default_writes, [saved["revision"]])
        self.assertEqual(self.rows, after)
        paused = self.wait_for("interrupted")
        self.assert_public(paused)
        self.assertEqual((paused["runId"], paused["completed"], paused["callsUsed"]), (saved["runId"], 1, 1))
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(self.rows, after)

    def test_only_a_new_restart_can_adopt_a_manual_claim_after_a_lost_ack(self):
        saved = self.checkpoint()
        entered, _ = self.answer(fixture.FINAL)
        self.lose_resume_ack(saved)
        self.assertFalse(entered.is_set())
        self.assertEqual(len(self.db.requests), 1)

        self.kill()
        self.db.scan_gate = None
        self.db.RequestHandlerClass = fixture.RestartPeer
        self.restart()
        self.assertTrue(entered.wait(8), "the new process did not resume the clean checkpoint")
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (saved["runId"], 2, 2))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)

    def test_queued_admission_stands_down_even_if_manual_write_did_not_commit(self):
        saved = self.checkpoint()
        self.db.RequestHandlerClass = BusyDuringScan
        self.db.default_writes = []
        self.db.release_scan = Event()
        try:
            with (self.root / ".ratchet/default-lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                self.restart()
                self.assertEqual(self.api("taskStatus").get("waitingForWorkspace"), 1)
            self.api("taskResume", runId=saved["runId"], completed=1, reject=True)
            self.assertEqual(json.loads(self.rows["task"]), saved)
        finally:
            self.db.release_scan.set()
        # Wait for the pending queue entry to be retired. A status read alone
        # could see the manual launch before the queued scanner runs.
        end = time.monotonic() + 6
        with (self.root / ".ratchet/default-task_pending").open("r") as marker:
            while True:
                try:
                    fcntl.flock(marker, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    self.assertLess(time.monotonic(), end, "Queued admission did not retire")
                    time.sleep(0.05)
        self.assertEqual(self.db.default_writes, [saved["revision"]])
        self.assertEqual(json.loads(self.rows["task"]), saved)
        self.assertEqual(len(self.db.requests), 1)
        self.assertEqual(self.wait_for("interrupted")["runId"], saved["runId"])
        self.manual_finish(saved)

    def test_a_lost_manual_ack_does_not_block_another_tenant(self):
        saved = self.checkpoint()
        # Create a second real checkpoint without resuming the first one.
        # Kill this process before it can discover either tenant.
        self.restart(gated=True)
        try:
            other = self.checkpoint(fixture.OTHER, prompt="Check the other inventory.")
        finally:
            self.db.scan_gate[1].set()
        self.assertEqual(len(self.db.requests), 2)
        entered, _ = self.answer("Other inventory confirmed.")
        self.lose_resume_ack(saved)
        self.assertTrue(entered.wait(8), "the other tenant was skipped")
        done = self.wait_for("completed", fixture.OTHER)
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (other["runId"], 2, 2))
        self.assertEqual(self.replies(fixture.OTHER), [fixture.FIRST, "Other inventory confirmed."])
        self.assertEqual(len(self.db.requests), 3)
        messages = str(self.db.requests[-1]["messages"])
        self.assertIn(other["prompt"], messages)
        self.assertNotIn(saved["prompt"], messages)
        self.assertEqual(self.db.default_writes, [saved["revision"]])
        self.assertEqual(self.replies(), [fixture.FIRST])

    def test_a_stale_resume_without_a_write_does_not_cancel_automatic_restart(self):
        saved = self.checkpoint()
        before = self.rows.copy()
        entered, _ = self.answer(fixture.FINAL)
        with self.delayed_scan():
            self.api("taskResume", runId=saved["runId"], completed=0, reject=True)
            self.assertEqual(self.rows, before)
            self.assertEqual(len(self.db.requests), 1)
        self.assertTrue(entered.wait(8), "a stale request suppressed a clean checkpoint")
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (saved["runId"], 2, 2))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)

    def test_manual_resume_can_dispatch_before_discovery_finishes(self):
        saved = self.checkpoint()
        entered, release = self.answer(fixture.FINAL, hold=True)
        try:
            with self.delayed_scan():
                resumed = self.api("taskResume", runId=saved["runId"], completed=1)
                self.assert_public(resumed)
                self.assertEqual(resumed["runId"], saved["runId"])
                self.assertTrue(entered.wait(8), "manual resume waited for the startup scan")
                self.assertEqual(len(self.db.requests), 2)
            self.assertEqual(self.api("taskStatus")["callsUsed"], 2)
        finally:
            release.set()
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (saved["runId"], 2, 2))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)

    def test_stop_during_a_manual_wait_wins_over_the_delayed_scan(self):
        saved = self.checkpoint(phases=3, callLimit=3, intervalMinutes=1440)
        with self.delayed_scan():
            resumed = self.api("taskResume", runId=saved["runId"], completed=1)
            self.assertEqual(resumed.get("waitingForPhase"), 1)
            self.api("taskStop", runId=saved["runId"])
            stopped = self.wait_for("stopped", timeout=3)
            self.assertEqual(stopped["nextPhaseAt"], saved["nextPhaseAt"])
            self.assertEqual((stopped["completed"], stopped["callsUsed"]), (1, 1))
            before = self.rows.copy()
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(self.rows, before)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)


if __name__ == "__main__":
    unittest.main()

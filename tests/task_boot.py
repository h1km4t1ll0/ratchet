"""Exercise startup contention before an idle checkpoint has been claimed."""

import fcntl
import json
import unittest
from contextlib import contextmanager

import task_restart as fixture


class FirstScanUnavailable(fixture.RestartPeer):
    def tenants(self):
        self.server.scans += 1
        self.unavailable = self.server.scans == 1
        return super().tenants()

    def respond(self, obj, code=200, pause=None):
        if getattr(self, "unavailable", False):
            return super().respond({}, 503)
        return super().respond(obj, code, pause)


class ClaimUnavailable(fixture.RestartPeer):
    def task_write(self, rows, data):
        self.server.claims += 1
        self.lost = self.server.claims == 1
        return super().task_write(rows, data)

    def respond(self, obj, code=200, pause=None):
        if getattr(self, "lost", False):
            return super().respond({}, 503)
        return super().respond(obj, code, pause)


class DuplicateTenant(ClaimUnavailable):
    def tenants(self):
        return "default\nother\ndefault"


class TaskBoot(fixture.RestartFixture):
    @contextmanager
    def busy_workspace(self):
        # Hold the same file lock as an interactive request. restart() waits
        # for the other tenant's task to be read without polling either task.
        with (self.root / ".ratchet/default-lock").open("a") as workspace:
            fcntl.flock(workspace, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.restart()
            self.assertEqual(len(self.db.requests), 1)
            self.assertEqual(self.replies(), [fixture.FIRST])
            yield

    def assert_finished_once(self, saved, entered):
        self.assertTrue(entered.wait(8), "missing automatic second phase")
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (saved["runId"], 2, 2))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)
        self.assertIn(fixture.FIRST, str(self.db.requests[-1]["messages"]))

    def test_workspace_contention_does_not_skip_the_checkpoint_or_block_other_tenants(self):
        saved = self.checkpoint()
        entered, _ = self.answer(fixture.FINAL)
        with self.busy_workspace():
            pending = self.api("taskStatus")
            self.assert_public(pending)
            self.assertEqual((pending["status"], pending["completed"], pending["callsUsed"]), ("running", 1, 1))
            self.assertEqual(json.loads(self.rows["task"]), saved)
        self.assert_finished_once(saved, entered)

    def test_stop_wins_before_the_workspace_is_released(self):
        saved = self.checkpoint()
        with self.busy_workspace():
            self.api("taskStop", runId=saved["runId"])
            stopped = self.wait_for("stopped")
            self.assertEqual((stopped["completed"], stopped["callsUsed"]), (1, 1))
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_waiter_cannot_switch_to_a_different_revision_of_the_same_run(self):
        saved = self.checkpoint()
        with self.busy_workspace():
            # Keep every other admission condition satisfied. A fresh scan
            # that forgets the original revision would resume this task.
            revision = "0" * 32 if saved["revision"] != "0" * 32 else "1" * 32
            changed = json.dumps(dict(saved, revision=revision))
            with self.db.task_lock:
                self.rows["task"] = changed
        self.wait_for("interrupted")
        self.assertEqual(self.rows["task"], changed)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_tenant_list_can_retry_after_a_503_without_repeating_a_phase(self):
        saved = self.checkpoint()
        entered, _ = self.answer(fixture.FINAL)
        self.db.scans = 0
        self.db.RequestHandlerClass = FirstScanUnavailable
        self.restart()
        self.assertEqual(self.db.scans, 2)
        self.assert_finished_once(saved, entered)

    def test_a_503_after_the_claim_never_retries_the_write_or_contacts_the_provider(self):
        saved = self.checkpoint()
        self.db.claims = 0
        self.db.RequestHandlerClass = ClaimUnavailable
        with self.busy_workspace():
            self.assertEqual(self.db.claims, 0)
        task = self.wait_for("interrupted")
        self.assertEqual((self.db.claims, task["callsUsed"]), (1, 1))
        self.assertNotEqual(json.loads(self.rows["task"])["resumeOwner"], saved["resumeOwner"])
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_duplicate_tenant_cannot_claim_again_after_a_lost_acknowledgement(self):
        saved = self.checkpoint()
        self.db.claims = 0
        self.db.RequestHandlerClass = DuplicateTenant
        self.restart()
        task = self.wait_for("interrupted")
        self.assertEqual(self.db.claims, 1)
        self.assertNotEqual(json.loads(self.rows["task"])["revision"], saved["revision"])
        self.assertEqual((task["completed"], task["callsUsed"]), (1, 1))
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def assert_lock_open_failure(self, name):
        saved = self.checkpoint()
        # A directory reliably forces open-for-write to fail even under root.
        path = self.root / ".ratchet" / name
        path.unlink(missing_ok=True)
        path.mkdir()
        self.restart()
        self.wait_for("interrupted", timeout=3)
        self.assertEqual(json.loads(self.rows["task"]), saved)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_workspace_open_error_is_not_contention(self):
        self.assert_lock_open_failure("default-lock")

    def test_pending_marker_open_error_cannot_keep_a_task_running(self):
        self.assert_lock_open_failure("default-task_pending")


if __name__ == "__main__":
    unittest.main()

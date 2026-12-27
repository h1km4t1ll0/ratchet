"""Exercise workspace contention before and after checkpoint admission."""

import fcntl
import json
import time
import unittest
from contextlib import contextmanager
from threading import Event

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
    def test_restart_metadata_requires_auto_resume(self):
        saved = self.checkpoint()
        del saved["autoResume"]
        self.rows["task"] = json.dumps(saved)
        self.assert_idle_restart(status=None)
        metadata = {key: saved.pop(key) for key in ("resumeOwner", "resumeConfig")}
        for extra in (metadata, dict(resumeOwner=metadata["resumeOwner"]), dict(resumeOwner=""),
                      dict(resumeConfig=metadata["resumeConfig"]), dict(resumeConfig="")):
            with self.subTest(fields=tuple(extra), empty="" in extra.values()):
                self.rows["task"] = json.dumps(dict(saved, **extra))
                before = self.rows.copy()
                self.api("taskStatus", reject=True)
                self.api("taskResume", runId=saved["runId"], completed=1, reject=True)
                self.assertEqual(self.rows, before)
                self.assertEqual(len(self.db.requests), 1)

        self.rows["task"] = json.dumps(saved)
        task = self.api("taskStatus")
        self.assertEqual((task["runId"], task["status"], task["completed"]), (saved["runId"], "interrupted", 1))
        self.assertNotIn("autoResume", task)

    def test_bad_pairing_wait_cannot_start_a_new_worker(self):
        saved = self.checkpoint()
        self.rows["task"] = json.dumps(dict(saved, waitingForCodex=0))
        before = self.rows.copy()
        self.restart()
        self.assertEqual(self.rows, before)
        self.api("taskStatus", reject=True)
        for flag in (None, True, "1", 0, 2, [], {}):
            with self.subTest(flag=flag):
                self.rows["task"] = json.dumps(dict(saved, waitingForCodex=flag))
                self.api("taskStatus", reject=True)
                self.api("taskResume", runId=saved["runId"], completed=1, reject=True)
        self.rows["task"] = json.dumps({**{k: v for k, v in saved.items()
                                           if k not in ("autoResume", "resumeOwner", "resumeConfig")},
                                       "waitingForCodex": 1})
        self.api("taskStatus", reject=True)
        self.assertEqual(len(self.db.requests), 1)
        self.assertEqual(self.replies(), [fixture.FIRST])

    @contextmanager
    def workspace_lock(self):
        # Hold the same file lock as an interactive request.
        with (self.root / ".ratchet/default-lock").open("a") as workspace:
            fcntl.flock(workspace, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield workspace

    @contextmanager
    def busy_workspace(self):
        # restart() waits for the other tenant's task to be read without polling either task.
        with self.workspace_lock():
            self.restart()
            self.assertEqual(len(self.db.requests), 1)
            self.assertEqual(self.replies(), [fixture.FIRST])
            yield

    def waiting_for_workspace(self):
        deadline = time.monotonic() + 6
        while True:
            task = self.api("taskStatus")
            self.assertEqual((task["status"], task["completed"], task["callsUsed"]), ("running", 1, 1))
            self.assertNotIn("waitingForWorkspace", json.loads(self.rows["task"]))
            if task.get("waitingForWorkspace") == 1:
                break
            self.assertLess(time.monotonic(), deadline, "missing workspace wait state")
            time.sleep(0.05)
        self.assert_public(task)
        self.assertNotIn("waitingForCodex", task)
        self.assertEqual(self.api("state")["task"], task)
        self.assertIsNone(self.api("taskStatus", fixture.OTHER))
        return task

    def assert_wait_cleared(self, task):
        self.assertNotIn("waitingForWorkspace", task)
        self.assertNotIn("waitingForCodex", task)
        self.assertNotIn("waitingForWorkspace", json.loads(self.rows["task"]))

    def assert_queue_released(self):
        deadline = time.monotonic() + 5
        marker = self.root / ".ratchet/default-task_pending"
        with marker.open("r") as handle:
            while True:
                try:
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    return
                except BlockingIOError:
                    self.assertLess(time.monotonic(), deadline, "stale restart kept the tenant queued")
                    time.sleep(0.05)

    def assert_finished_once(self, saved, entered):
        self.assertTrue(entered.wait(8), "missing automatic second phase")
        done = self.wait_for("completed")
        self.assert_wait_cleared(done)
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (saved["runId"], 2, 2))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)
        self.assertIn(fixture.FIRST, str(self.db.requests[-1]["messages"]))

    def test_workspace_contention_does_not_skip_the_checkpoint_or_block_other_tenants(self):
        saved = self.checkpoint()
        entered, _ = self.answer(fixture.FINAL)
        with self.busy_workspace():
            self.assertEqual(self.waiting_for_workspace()["runId"], saved["runId"])
            self.assertEqual(json.loads(self.rows["task"]), saved)
        self.assert_finished_once(saved, entered)

    def test_future_observation_restarts_and_stops_while_the_workspace_is_busy(self):
        saved = self.checkpoint(phases=3, callLimit=3, intervalMinutes=1440)
        history = self.rows["sessions/notes"]
        with self.busy_workspace():
            waiting = self.api("taskStatus")
            self.assert_public(waiting)
            self.assertEqual((waiting["status"], waiting.get("waitingForPhase")), ("running", 1))
            self.assert_wait_cleared(waiting)
            self.assertEqual(self.api("state")["task"], waiting)
            claimed = json.loads(self.rows["task"])
            self.assertNotEqual(claimed["resumeOwner"], saved["resumeOwner"])
            self.assertNotEqual(claimed["revision"], saved["revision"])
            self.assertNotIn("waitingForPhase", claimed)
            self.api("taskStop", runId=saved["runId"])
            stopped = self.wait_for("stopped", timeout=3)
            self.assert_wait_cleared(stopped)
            self.assertNotIn("waitingForPhase", stopped)
        self.assertEqual(self.api("taskStatus"), stopped)
        persisted = json.loads(self.rows["task"])
        for record in (waiting, claimed, stopped, persisted):
            for key in ("runId", "completed", "callLimit", "callsUsed", "meteredCalls", "reportedTokens",
                        "intervalMinutes", "nextPhaseAt"):
                self.assertEqual(record[key], saved[key], key)
        for record in (claimed, persisted):
            self.assertEqual(record["lastReportAt"], saved["lastReportAt"])
            self.assertEqual(record["evidence"], saved["evidence"])
        self.assertEqual(self.rows["sessions/notes"], history)
        self.assertEqual(len(self.db.requests), 1)

    def test_future_observation_cannot_claim_a_changed_connection(self):
        self.checkpoint(phases=3, callLimit=3, intervalMinutes=1440)
        self.db.settings = dict(self.db.settings, model="another-fixture")
        before = self.rows.copy()
        with self.busy_workspace():
            self.assertEqual(self.rows, before)
        self.wait_for("interrupted")
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), 1)

    def test_overdue_observation_still_needs_the_workspace_before_claiming(self):
        saved = self.checkpoint(phases=3, callLimit=3, intervalMinutes=1)
        # Age the checkpoint and its chat history together while the engine is down.
        for key in ("updated", "lastReportAt", "nextPhaseAt"):
            saved[key] -= 120_000
        self.rows["task"] = json.dumps(saved)
        events = [json.loads(row) for row in self.rows["sessions/notes"].splitlines()]
        for row in events:
            row["time"] -= 120_000
        self.rows["sessions/notes"] = "".join(json.dumps(row) + "\n" for row in events)
        with self.busy_workspace():
            self.assertNotIn("waitingForPhase", self.waiting_for_workspace())
            self.assertEqual(json.loads(self.rows["task"]), saved)
            self.api("taskStop", runId=saved["runId"])
            self.wait_for("stopped")
        self.assertEqual(len(self.db.requests), 1)

    def test_stop_wins_before_the_workspace_is_released(self):
        saved = self.checkpoint()
        with self.busy_workspace():
            self.waiting_for_workspace()
            self.assert_wait_cleared(self.api("taskStop", runId=saved["runId"]))
            stopped = self.wait_for("stopped")
            self.assert_wait_cleared(stopped)
            self.assertEqual((stopped["completed"], stopped["callsUsed"]), (1, 1))
            self.assert_queue_released()
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    @contextmanager
    def paired_worker_waiting_for_workspace(self):
        # The worker already owns the task and has no Codex connection.
        # Block the next phase before letting the scripted host reconnect.
        task = self.wait_for_pairing()
        self.assertNotIn("waitingForWorkspace", task)
        with self.workspace_lock() as workspace:
            self.assertEqual(self.api("taskStatus"), task)
            with self.bridge(fixture.FINAL) as requests:
                pending = self.waiting_for_workspace()
                self.assertEqual(pending["runId"], task["runId"])
                self.assertEqual((pending["meteredCalls"], pending["reportedTokens"]), (1, 17))
                self.assertEqual(requests, [])
                yield workspace, requests, task["runId"]
        self.assertEqual(self.db.requests, [])

    def test_paired_worker_spends_its_remaining_call_only_after_workspace_release(self):
        with self.paired_worker_waiting_for_workspace() as (workspace, requests, run):
            fcntl.flock(workspace, fcntl.LOCK_UN)
            done = self.wait_for("completed")
            self.assert_wait_cleared(done)
            self.assertEqual((done["runId"], done["completed"]), (run, 2))
            self.assertEqual((done["callsUsed"], done["meteredCalls"], done["reportedTokens"]), (2, 2, 34))
            self.assertEqual(len(requests), 1)
            self.assertIn(fixture.FIRST, str(requests[0]["messages"]))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])

    def test_stop_clears_the_paired_worker_wait_without_contacting_the_host(self):
        with self.paired_worker_waiting_for_workspace() as (_, requests, run):
            self.assert_wait_cleared(self.api("taskStop", runId=run))
            stopped = self.wait_for("stopped")
            self.assert_wait_cleared(stopped)
            self.assertEqual((stopped["callsUsed"], stopped["meteredCalls"], stopped["reportedTokens"]), (1, 1, 17))
            self.assertEqual(requests, [])
        self.assertEqual(self.replies(), [fixture.FIRST])

    def test_an_active_phase_holding_the_workspace_is_not_waiting_for_it(self):
        saved = self.checkpoint()
        entered, release = self.answer(fixture.FINAL, hold=True)
        self.restart()
        try:
            self.assertTrue(entered.wait(8))
            state = self.api("state")
            self.assertTrue(state["busy"])
            self.assertEqual(state["task"]["status"], "running")
            self.assert_wait_cleared(state["task"])
        finally:
            release.set()
        self.assert_finished_once(saved, entered)

    def test_restart_after_every_report_draft_and_review_in_one_full_mission(self):
        # Hold the ACK after each durable checkpoint. Every next request must
        # come from a new process without a manual resume or another budget.
        plan = "\n".join(f"{n}. Inspect part {n}" for n in range(1, 13))
        reports = [f"Finding from part {n}." for n in range(1, 12)]
        reports[0] = plan + "\n\n" + reports[0]
        draft = "Only ten parts were checked."
        corrected = "All eleven parts were checked."
        review = [draft, "REVISE\nInclude the last part.", corrected, "PASS\nAll parts accounted for."]
        owners = set()
        for used, answer in enumerate(reports + review, 1):
            self.answer(answer)
            entered, release = Event(), Event()
            self.db.pause_checkpoint = dict(callsUsed=used), entered, release
            try:
                if used == 1:
                    task = self.api("taskStart", **dict(fixture.CHAT, phases=12, callLimit=15, autoResume=1, review=1))
                elif used == 2:
                    with self.workspace_lock():
                        self.restart()
                        paused = self.api("taskStatus")
                        self.assertEqual((paused["runId"], paused["status"], paused["callsUsed"]),
                                         (task["runId"], "running", 1))
                else:
                    self.restart()
                self.assertTrue(entered.wait(10), f"missing checkpoint after request {used}")
                self.kill()
            finally:
                release.set()
            saved = json.loads(self.rows["task"])
            owners.add(saved["resumeOwner"])
            self.assertEqual(len(owners), used)
            self.assertEqual((saved["runId"], saved["callLimit"]), (task["runId"], 15))
            self.assertEqual((len(self.db.requests), saved["callsUsed"]), (used, used))
            self.assertEqual((saved["completed"], len(saved["evidence"])), (min(used, 11),) * 2)
            self.assertNotIn(draft, self.rows["sessions/notes"])
            self.assertNotIn(corrected, self.rows["sessions/notes"])
        self.assertEqual((saved["reviewState"], saved["repairs"]), ("approved", 1))
        self.restart()
        done = self.wait_for("completed")
        self.assertEqual((done["callsUsed"], done["completed"], done["repairs"]), (15, 12, 1))
        self.assertEqual(self.replies(), reports + [corrected])
        self.assertEqual(len(self.db.requests), 15)
        for n in range(1, 12):
            self.assertIn(f"Finding from part {n}.", str(self.db.requests[-1]["messages"]))

    def assert_legacy_review_waits(self, state, verdict):
        self.db.settings = dict(self.db.settings, steps="3")
        for reply in (fixture.FIRST, fixture.FINAL, verdict + "\nCheck the inventory."):
            self.answer(reply)
        request = dict(fixture.CHAT, autoResume=1, review=1, callLimit=5)
        started = self.crash_after_save(fixture.ADMIN, request, dict(reviewState=state))
        clean = self.rows["task"]
        record = json.loads(clean)
        self.assertEqual((record["status"], record["active"], record["callsUsed"]), ("running", 0, 3))
        self.assertEqual(record["reviewDraft"], fixture.FINAL)
        for separator in ("\u2028", "\u2029"):
            with self.subTest(separator=ascii(separator)):
                note = "Check the inventory." + separator + "One more line."
                self.rows["task"] = json.dumps(dict(record, reviewNote=note), ensure_ascii=False)
                try:
                    self.assert_idle_restart()
                    task = self.api("taskStatus")
                    self.assert_public(task)
                    self.assertEqual((task["runId"], task["reviewState"], task["reviewNote"]),
                                     (started["runId"], state, note))
                    self.assertNotIn("reviewDraft", task)
                    self.assertEqual(self.replies(), [fixture.FIRST])
                    self.assertEqual(len(self.db.requests), 3)
                finally:
                    self.kill()

        # The same checkpoint with its original reason must still qualify for automatic restart.
        self.rows["task"] = clean
        answer = fixture.FINAL
        if state == "repairing":
            answer = "Seven issues remain open in the inventory."
            self.answer(answer)
            self.answer("PASS\nMatches the inventory.")
        self.restart()
        done = self.wait_for("completed")
        self.assertEqual(done["runId"], started["runId"])
        self.assertEqual(self.replies(), [fixture.FIRST, answer])
        self.assertEqual(len(self.db.requests), 5 if state == "repairing" else 3)

    def test_boot_cannot_publish_a_legacy_multiline_approval(self):
        self.assert_legacy_review_waits("approved", "PASS")

    def test_boot_cannot_send_legacy_multiline_feedback_to_the_model(self):
        self.assert_legacy_review_waits("repairing", "REVISE")

    def test_waiter_cannot_switch_to_a_different_revision_of_the_same_run(self):
        saved = self.checkpoint()
        with self.busy_workspace():
            # Keep every other admission condition satisfied. A fresh scan
            # that forgets the original revision would resume this task.
            revision = "0" * 32 if saved["revision"] != "0" * 32 else "1" * 32
            changed = json.dumps(dict(saved, revision=revision))
            with self.db.task_lock:
                self.rows["task"] = changed
            self.assert_queue_released()
        self.wait_for("interrupted")
        self.assertEqual(self.rows["task"], changed)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_a_replacement_cannot_inherit_the_wait_or_accept_stop_from_a_stale_marker(self):
        saved = self.checkpoint()
        with self.busy_workspace():
            self.assertEqual(self.api("taskStatus")["status"], "running")
            other = dict(saved, runId="d" * 32, revision="e" * 32, resumeOwner="f" * 32)
            changed = json.dumps(other)
            with self.db.task_lock:
                self.rows["task"] = changed
            task = self.api("taskStatus")
            self.assertEqual((task["status"], task["runId"]), ("interrupted", other["runId"]))
            self.assert_wait_cleared(task)
            self.api("taskStop", runId=other["runId"], reject=True)
            self.assert_queue_released()
        self.assertEqual(self.rows["task"], changed)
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

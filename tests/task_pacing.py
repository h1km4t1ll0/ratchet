"""Verify durable observation deadlines on the isolated HTTP engine."""

import fcntl
import json
import time
import unittest
from threading import Event

import task_restart as fixture


OBSERVE = dict(fixture.CHAT, phases=3, callLimit=3, intervalMinutes=1)
SECOND = "A later check still finds seven open issues."
MINUTE = 60_000


class ObservationPeer(fixture.RestartPeer):
    def model_reply(self, request):
        self.server.arrivals.append(time.time_ns() // 1_000_000)
        return super().model_reply(request)


class TaskPacing(fixture.RestartFixture):
    def report_time(self, index):
        events = [json.loads(row) for row in self.rows["sessions/notes"].splitlines()]
        return [event["time"] for event in events if "taskReport" in event][index]

    def simulate_outage(self, elapsed=10 * MINUTE):
        # The engine is down. Age both persisted clocks and the matching
        # transcript by the same amount without changing the observation gap.
        saved = json.loads(self.rows["task"])
        for key in ("updated", "lastReportAt", "nextPhaseAt"):
            saved[key] -= elapsed
        self.rows["task"] = json.dumps(saved)
        events = [json.loads(row) for row in self.rows["sessions/notes"].splitlines()]
        for row in events:
            row["time"] -= elapsed
        self.rows["sessions/notes"] = "".join(json.dumps(row) + "\n" for row in events)

    def assert_deadline(self, task, completed, minutes, waiting):
        reported = self.report_time(completed - 1)
        due = reported + minutes * MINUTE
        self.assertEqual((task["intervalMinutes"], task["nextPhaseAt"]), (minutes, due))
        self.assertEqual((task["completed"], task["callsUsed"]), (completed, completed))
        self.assertNotIn("lastReportAt", task)
        if waiting:
            self.assertEqual((task["status"], task.get("waitingForPhase")), ("running", 1))
            self.assertNotIn("waitingForWorkspace", task)
            self.assertNotIn("waitingForCodex", task)
        else:
            self.assertNotIn("waitingForPhase", task)
        saved = json.loads(self.rows["task"])
        self.assertEqual((saved["lastReportAt"], saved["nextPhaseAt"]), (reported, due))
        self.assertNotIn("waitingForPhase", saved)
        return due

    def wait_for_gap(self, completed, minutes=1):
        deadline = time.monotonic() + 8
        while True:
            task = self.api("taskStatus")
            if task["completed"] == completed and task.get("waitingForPhase") == 1:
                break
            self.assertEqual(task["status"], "running")
            self.assertLess(time.monotonic(), deadline, "missing observation wait state")
            time.sleep(0.05)
        self.assert_deadline(task, completed, minutes, waiting=True)
        self.assert_released(time.monotonic())
        self.assertEqual(self.api("state")["task"], task)
        return task

    def test_only_sequential_observations_can_use_a_bounded_whole_minute_gap(self):
        for invalid in (-1, 1441, 1.5, "1", True, None):
            with self.subTest(interval=invalid):
                self.api("taskStart", **dict(OBSERVE, intervalMinutes=invalid), reject=True)
        for invalid in (dict(phases=2), dict(phases=4, callLimit=4, parallelism=2),
                        dict(nextPhaseAt=1), dict(lastReportAt=1)):
            with self.subTest(fields=invalid):
                self.api("taskStart", **dict(OBSERVE, **invalid), reject=True)
        for ticket in (fixture.OPERATOR, fixture.VIEWER):
            self.api("taskStart", ticket, **OBSERVE, reject=True)
        self.assertIsNone(self.api("taskStatus"))
        self.assertNotIn("titles/notes", self.rows)
        self.assertEqual(self.db.requests, [])

    def test_zero_keeps_immediate_tasks_compatible_with_unscheduled_checkpoints(self):
        self.answer(fixture.FIRST)
        self.answer(fixture.FINAL)
        self.api("taskStart", **fixture.CHAT, intervalMinutes=0)
        done = self.wait_for("completed")
        for record in (done, json.loads(self.rows["task"])):
            for key in ("intervalMinutes", "lastReportAt", "nextPhaseAt", "waitingForPhase"):
                self.assertNotIn(key, record)
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 2)

    def test_one_real_minute_survives_restart_without_delaying_synthesis_or_review(self):
        self.db.arrivals = []
        self.db.RequestHandlerClass = ObservationPeer
        saved = self.checkpoint(**dict(OBSERVE, callLimit=4, review=1))
        first = self.report_time(0)
        due = first + MINUTE
        self.assertEqual(saved["nextPhaseAt"], due)
        self.assertIn("Timed observations", str(self.db.requests[0]["messages"]))
        entered, release = self.answer(SECOND, hold=True)
        self.answer(fixture.FINAL)
        self.answer("PASS\nBoth observations support the result.")
        self.restart()
        waiting = self.wait_for_gap(1)
        self.assert_public(waiting)
        self.assertEqual((waiting["runId"], waiting["callLimit"]), (saved["runId"], 4))
        self.assertNotEqual(json.loads(self.rows["task"])["resumeOwner"], saved["resumeOwner"])
        self.assertIsNone(self.api("taskStatus", fixture.OTHER))
        # A real mutation must still be able to acquire the workspace.
        self.api("rename", id="notes", input="Waiting on a second sample")
        self.assertEqual(self.rows["titles/notes"], "Waiting on a second sample")
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertFalse(entered.wait(2))
        self.assertEqual(self.api("taskStatus"), waiting)
        self.assertEqual(len(self.db.requests), 1)
        self.assertTrue(entered.wait(70), "second observation did not start")
        try:
            self.assertGreaterEqual(self.db.arrivals[1], due)
            active = self.api("taskStatus")
            self.assertEqual((active["completed"], active["callsUsed"], active["callLimit"]), (1, 2, 4))
            self.assertNotIn("waitingForPhase", active)
            prompt = str(self.db.requests[1]["messages"])
            for value in ("Timed observations", str(first), fixture.FIRST):
                self.assertIn(value, prompt)
        finally:
            release.set()
        done = self.wait_for("completed")
        self.assertEqual((done["completed"], done["reviewState"], done["callsUsed"]), (3, "approved", 4))
        self.assertEqual(len(self.db.requests), 4)
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])
        for record in (done, json.loads(self.rows["task"])):
            self.assertEqual(record["intervalMinutes"], 1)
            for key in ("lastReportAt", "nextPhaseAt", "waitingForPhase"):
                self.assertNotIn(key, record)

    def test_restarted_timer_hands_off_to_a_busy_workspace_without_a_reservation(self):
        saved = self.checkpoint(**OBSERVE)
        # Return from an outage with twelve seconds left on the observation timer.
        self.simulate_outage(MINUTE - 12_000)
        due = self.report_time(0) + MINUTE
        entered, _ = self.answer(SECOND)
        self.answer(fixture.FINAL)
        with (self.root / ".ratchet/default-lock").open("a") as workspace:
            fcntl.flock(workspace, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.restart()
            timed = self.api("taskStatus")
            self.assertEqual(self.assert_deadline(timed, 1, 1, waiting=True), due)
            claimed = self.rows["task"]
            self.assertNotEqual(json.loads(claimed)["resumeOwner"], saved["resumeOwner"])
            deadline = time.monotonic() + 18
            while True:
                self.assertFalse(entered.wait(0.25), "provider reached while workspace was locked")
                task = self.api("taskStatus")
                if task.get("waitingForWorkspace") == 1:
                    break
                self.assertLess(time.monotonic(), deadline, "missing workspace wait at the deadline")
            self.assertGreaterEqual(time.time_ns() // 1_000_000, due)
            self.assertNotIn("waitingForPhase", task)
            self.assertEqual((task["callsUsed"], task["completed"]), (1, 1))
            self.assertEqual(self.rows["task"], claimed)
            self.assertEqual(len(self.db.requests), 1)
        self.assertTrue(entered.wait(8), "missing observation after the workspace was released")
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["callsUsed"]), (saved["runId"], 3))
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 3)

    def test_stop_and_explicit_resume_cannot_skip_or_reset_a_day_long_gap(self):
        self.answer(fixture.FIRST)
        task = self.api("taskStart", **dict(OBSERVE, intervalMinutes=1440))
        self.assertEqual(task["intervalMinutes"], 1440)
        self.assertNotIn("nextPhaseAt", task)
        self.assertNotIn("waitingForPhase", task)
        waiting = self.wait_for_gap(1, minutes=1440)
        self.assertNotIn("autoResume", waiting)
        run = waiting["runId"]
        self.api("taskStop", fixture.OTHER, runId=run, reject=True)
        self.api("taskStop", runId="different", reject=True)
        self.assertEqual(self.api("taskStatus"), waiting)
        self.api("taskStop", runId=run)
        stopped = self.wait_for("stopped", timeout=3)
        self.assert_deadline(stopped, 1, 1440, waiting=False)
        self.kill()
        self.assert_idle_restart("stopped")
        self.api("taskResume", runId=run, completed=0, reject=True)
        self.api("taskResume", runId=run, completed=1)
        resumed = self.wait_for_gap(1, minutes=1440)
        self.assertEqual((resumed["nextPhaseAt"], resumed["callLimit"]), (waiting["nextPhaseAt"], 3))
        self.kill()
        self.assert_idle_restart()
        self.assert_deadline(self.api("taskStatus"), 1, 1440, waiting=False)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def crash_before_observation_checkpoint(self):
        entered, release = Event(), Event()
        self.db.pause_report = fixture.FIRST, entered, release
        self.answer(fixture.FIRST)
        try:
            task = self.api("taskStart", **OBSERVE, autoResume=1)
            self.assertTrue(entered.wait(8))
            self.kill()
        finally:
            release.set()
        self.assertEqual(json.loads(self.rows["task"])["completed"], 0)
        return task

    def test_lost_append_ack_recovers_the_deadline_from_the_saved_report(self):
        task = self.crash_before_observation_checkpoint()
        due = self.report_time(0) + MINUTE
        with (self.root / ".ratchet/default-lock").open("a") as workspace:
            fcntl.flock(workspace, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.restart()
            self.assert_deadline(self.api("taskStatus"), 1, 1, waiting=True)
        waiting = self.wait_for_gap(1)
        self.assertEqual((waiting["runId"], waiting["nextPhaseAt"]), (task["runId"], due))
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_legacy_header_needs_manual_resume_and_keeps_the_original_deadline(self):
        task = self.crash_before_observation_checkpoint()
        header, reply = [json.loads(line) for line in self.rows["sessions/notes"].splitlines()]
        header.pop("taskAttempt", None)
        self.rows["sessions/notes"] = json.dumps(header) + "\n" + json.dumps(reply) + "\n"
        self.restart()
        interrupted = self.wait_for("interrupted")
        due = self.assert_deadline(interrupted, 1, 1, waiting=False)
        self.api("taskResume", runId=task["runId"], completed=1)
        resumed = self.wait_for_gap(1)
        self.assertEqual(resumed["nextPhaseAt"], due)
        self.assertEqual(self.replies(), [fixture.FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_disconnected_codex_is_reported_only_after_the_observation_is_due(self):
        self.db.settings = dict(self.db.settings, codex="on")
        with self.bridge(fixture.FIRST) as requests:
            saved = self.checkpoint(codex=True, **OBSERVE)
            self.assertEqual(len(requests), 1)
        self.restart()
        waiting = self.wait_for_gap(1)
        self.assertEqual(waiting["nextPhaseAt"], saved["nextPhaseAt"])
        self.assertEqual((waiting["meteredCalls"], waiting["reportedTokens"]), (1, 17))
        self.kill()
        self.simulate_outage()
        self.restart()
        pairing = self.waiting_for_codex()
        self.assertNotIn("waitingForPhase", pairing)
        self.assertEqual((pairing["callsUsed"], pairing["reportedTokens"]), (1, 17))
        with self.bridge(SECOND, fixture.FINAL) as requests:
            done = self.wait_for("completed")
            self.assertEqual(len(requests), 2)
        self.assertEqual((done["callsUsed"], done["meteredCalls"], done["reportedTokens"]), (3, 3, 51))
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])
        self.assertEqual(self.db.requests, [])

    def test_first_host_paired_during_a_restarted_gap_cannot_be_replaced_silently(self):
        self.db.settings = dict(self.db.settings, codex="on")
        with self.bridge(fixture.FIRST):
            self.checkpoint(codex=True, **OBSERVE)
        self.simulate_outage(MINUTE - 15000)
        self.restart()
        waiting = self.wait_for_gap(1)
        checkpoint = self.rows["task"]
        with self.bridge() as first:
            # Keep the first host available across two worker polls. No model
            # request or workspace reservation is needed to pin the pairing.
            time.sleep(2)
            self.api("rename", id="notes", input="Checking a timed observation")
            self.assertEqual(self.api("taskStatus"), waiting)
            self.assertEqual(first, [])
        with self.bridge(SECOND, fixture.FINAL) as replacement:
            self.assertEqual(self.api("taskStatus"), waiting)
            self.assertEqual(self.rows["task"], checkpoint)
            failed = self.wait_for("failed", timeout=20)
            self.assertIn("model connection changed", failed["error"])
            self.assertEqual(failed["nextPhaseAt"], waiting["nextPhaseAt"])
            self.assertEqual((failed["callsUsed"], failed["meteredCalls"], failed["reportedTokens"]), (1, 1, 17))
            self.assertEqual(self.replies(), [fixture.FIRST])
            self.assertEqual(replacement, [])

            # A deliberate resume can pin the new host once the gap has elapsed.
            self.assert_released(time.monotonic())
            self.api("taskResume", runId=waiting["runId"], completed=1)
            done = self.wait_for("completed")
            self.assertEqual((done["completed"], done["callsUsed"]), (3, 3))
            self.assertEqual(len(replacement), 2)
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])
        self.assertEqual(self.db.requests, [])

    def test_a_long_outage_runs_one_overdue_observation_without_a_catch_up_burst(self):
        self.checkpoint(**dict(OBSERVE, phases=5, callLimit=5))
        self.simulate_outage()
        self.answer(SECOND)
        early, _ = self.answer("This observation would be too early.")
        self.restart()
        waiting = self.wait_for_gap(2)
        self.assertGreater(waiting["nextPhaseAt"], time.time_ns() // 1_000_000)
        self.assertFalse(early.wait(1), "missed intervals must not generate extra attempts")
        self.assertEqual(self.api("taskStatus"), waiting)
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND])
        self.assertEqual(len(self.db.requests), 2)

    def test_missing_or_inconsistent_saved_clocks_cannot_authorize_an_early_phase(self):
        saved = self.checkpoint(**dict(OBSERVE, phases=4, callLimit=4))
        changes = [dict(nextPhaseAt=1), dict(nextPhaseAt=saved["nextPhaseAt"] - 1),
                   dict(lastReportAt=0), dict(lastReportAt=2**64 - 1), dict(intervalMinutes=2),
                   dict(intervalMinutes=0), dict(parallelism=2)]
        for key in ("lastReportAt", "nextPhaseAt", "intervalMinutes"):
            changes.append({key: None})
        for change in changes:
            with self.subTest(change=change):
                damaged = dict(saved, **change)
                self.rows["task"] = json.dumps({key: value for key, value in damaged.items() if value is not None})
                try:
                    self.assert_idle_restart(status=None)
                    self.api("taskStatus", reject=True)
                    self.api("taskResume", runId=saved["runId"], completed=1, reject=True)
                    self.assertEqual(len(self.db.requests), 1)
                finally:
                    self.kill()


if __name__ == "__main__":
    unittest.main()

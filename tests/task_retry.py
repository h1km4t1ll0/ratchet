"""Exercise provider backoff through the offline HTTP engine and a scripted Codex host."""

import json
import time
import unittest

from background_tasks import tool
import task_restart as fixture

MINUTE = 60_000
REQUEST = dict(fixture.CHAT, phases=3, callLimit=6, intervalMinutes=1440, retryProvider=1)
SECOND = "The later sample still shows seven issues."


class ProviderPeer(fixture.RestartPeer):
    def respond(self, obj, code=200, pause=None):
        if self.path == "/model" and code == 503:
            code = self.server.refusal
        return super().respond(obj, code, pause)


class ProviderRetry(fixture.RestartFixture):
    def setUp(self):
        super().setUp()
        self.db.RequestHandlerClass = ProviderPeer
        self.db.refusal = 503

    def age(self, delta):
        # Only while stopped. Advance past a real stored one-day deadline and
        # any scheduled backoff, preserving the interval and transcript times.
        task = json.loads(self.rows["task"])
        for key in ("lastReportAt", "nextPhaseAt", "providerFailedAt", "providerRetryAt", "updated"):
            if key in task:
                task[key] -= delta
        self.rows["task"] = json.dumps(task)
        events = [json.loads(row) for row in self.rows["sessions/notes"].splitlines()]
        for row in events:
            row["time"] -= delta
        self.rows["sessions/notes"] = "".join(json.dumps(item) + "\n" for item in events)

    def due(self, **options):
        saved = self.checkpoint(**dict(REQUEST, **options))
        self.assertEqual(saved["nextPhaseAt"] - saved["lastReportAt"], 1440 * MINUTE)
        self.age(1441 * MINUTE)
        return saved["runId"]

    def waiting(self, index, minutes, calls):
        deadline = time.monotonic() + 10
        while True:
            status = self.api("taskStatus")
            self.assertEqual(status["status"], "running", status)
            if status.get("waitingForProvider") == 1:
                break
            self.assertLess(time.monotonic(), deadline, status)
            time.sleep(0.05)
        self.assert_public(status)
        self.assert_released(time.monotonic())
        self.assertEqual((status["retryProvider"], status["providerRetries"]), (1, index))
        self.assertEqual((status["completed"], status["callsUsed"]), (1, calls))
        self.assertNotIn("providerFailedAt", status)
        self.assertNotIn("waitingForPhase", status)
        self.assertNotIn("waitingForCodex", status)
        task = json.loads(self.rows["task"])
        self.assertEqual((task["active"], task["attempt"]), (0, ""))
        self.assertEqual(status["providerRetryAt"], task["providerFailedAt"] + minutes * MINUTE)
        self.assertGreater(task["providerFailedAt"], status["nextPhaseAt"])
        self.assertNotIn("waitingForProvider", task)
        self.assertEqual(self.replies(), [fixture.FIRST])
        return status

    def test_requires_explicit_consent_and_rejects_forged_retry_state(self):
        valid = dict(REQUEST, autoResume=1)
        for changes in (dict(autoResume=0), dict(intervalMinutes=0), dict(retryProvider=True),
                        dict(retryProvider=2), dict(providerRetries=1), dict(providerRetryAt=1),
                        dict(providerFailedAt=1), dict(waitingForProvider=1), dict(providerHostWait=1)):
            with self.subTest(changes=changes):
                self.api("taskStart", **dict(valid, **changes), reject=True)
        self.api("taskStart", **REQUEST, reject=True)
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.db.requests, [])

    def test_restart_preserves_wait_and_success_publishes_once(self):
        self.db.refusal = 429
        run = self.due()
        self.answer(None)
        self.restart()
        initial = self.waiting(1, 1, 2)
        self.api("rename", id="notes", input="Waiting for capacity")
        self.kill()
        self.restart()
        restored = self.waiting(1, 1, 2)
        self.assertEqual(restored["providerRetryAt"], initial["providerRetryAt"])
        self.assertEqual(len(self.db.requests), 2)
        self.kill()
        self.age(2 * MINUTE)
        self.answer(SECOND)
        self.answer(fixture.FINAL)
        self.restart()
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["callsUsed"]), (run, 4))
        self.assertEqual([row["callsUsed"] for row in done["phaseUsage"]], [1, 2, 1])
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])
        self.assertEqual(len(self.db.requests), 4)
        self.assertNotIn("providerRetryAt", done)

    def test_backoff_is_bounded_even_when_more_budget_is_available(self):
        self.db.settings.update(steps="4")
        self.due(callLimit=9)
        for index, minutes in enumerate((1, 5, 15), 1):
            self.answer(None)
            self.restart()
            self.waiting(index, minutes, 1 + index)
            self.kill()
            self.age((minutes + 1) * MINUTE)
        self.answer(None)
        self.restart()
        failed = self.wait_for("failed")
        self.assertEqual(failed["callsUsed"], 5)
        self.assertEqual(len(self.db.requests), 5)
        self.assertEqual(self.replies(), [fixture.FIRST])

    def test_stop_and_resume_keep_deadline_and_release_workspace(self):
        run = self.due()
        self.answer(None)
        self.restart()
        waiting = self.waiting(1, 1, 2)
        self.api("taskStop", runId=run)
        stopped = self.wait_for("stopped", timeout=4)
        self.assertNotIn("waitingForProvider", stopped)
        self.assertEqual(stopped["providerRetryAt"], waiting["providerRetryAt"])
        self.api("taskResume", runId=run, completed=1)
        resumed = self.waiting(1, 1, 2)
        self.assertEqual(resumed["providerRetryAt"], waiting["providerRetryAt"])
        self.assertEqual(len(self.db.requests), 2)

    def test_no_retry_can_spend_the_reserved_final_call(self):
        self.due(callLimit=3)
        self.answer(None)
        self.restart()
        failed = self.wait_for("failed")
        self.assertEqual((failed["callsUsed"], failed["callLimit"]), (2, 3))
        self.assertNotIn("providerRetryAt", failed)

    def test_permanent_failure_never_retries(self):
        self.db.refusal = 401
        self.due()
        self.answer(None)
        self.restart()
        failed = self.wait_for("failed")
        self.assertIn("401", failed["error"])
        self.assertEqual(failed["callsUsed"], 2)

    def test_no_replay_after_a_tool_ran(self):
        self.due()
        self.answer(tool("list", path="."))
        self.answer(None)
        self.restart()
        failed = self.wait_for("failed")
        self.assertEqual(failed["callsUsed"], 3)
        self.assertNotIn("providerRetryAt", failed)

    def test_no_autoretry_of_initial_observation(self):
        self.answer(None)
        self.api("taskStart", **REQUEST, autoResume=1)
        self.assertEqual(self.wait_for("failed")["callsUsed"], 1)
        self.assertEqual(len(self.db.requests), 1)

    def test_no_autoretry_of_synthesis(self):
        self.due()
        self.answer(SECOND)
        self.answer(None)
        self.restart()
        failed = self.wait_for("failed")
        self.assertEqual((failed["completed"], failed["callsUsed"]), (2, 3))
        self.assertNotIn("providerRetryAt", failed)

    def test_auto_resume_alone_gives_no_permission_for_provider_retries(self):
        request = dict(REQUEST)
        del request["retryProvider"]
        self.checkpoint(**request)
        self.age(1441 * MINUTE)
        self.answer(None)
        self.restart()
        failed = self.wait_for("failed")
        self.assertEqual((failed["completed"], failed["callsUsed"]), (1, 2))
        self.assertNotIn("retryProvider", failed)
        self.assertNotIn("providerRetryAt", failed)

    def test_corrupted_retry_timer_cannot_be_admitted(self):
        self.due()
        self.answer(None)
        self.restart()
        self.waiting(1, 1, 2)
        self.kill()
        valid = json.loads(self.rows["task"])
        for changes in (dict(providerRetryAt=1), dict(providerFailedAt=0), dict(providerRetries=4),
                        dict(providerRetries=0), dict(retryProvider=0), dict(waitingForProvider=1)):
            with self.subTest(changes=changes):
                self.rows["task"] = json.dumps(dict(valid, **changes))
                self.assert_idle_restart(status=None)
                self.api("taskStatus", reject=True)
                self.kill()
        self.assertEqual(len(self.db.requests), 2)

    def test_missing_codex_heartbeat_costs_nothing_and_a_new_process_needs_manual_resume(self):
        self.db.settings.update(codex="on")
        with self.bridge(fixture.FIRST):
            saved = self.checkpoint(codex=True, **REQUEST)
        self.age(1440 * MINUTE - 9_000)
        self.restart()
        with self.bridge() as original:
            # Give the idle worker two heartbeat polls to pin this host.
            time.sleep(2.2)
            self.assertEqual(original, [])
        waiting = self.waiting(1, 1, 1)
        self.assertEqual((waiting["reportedTokens"], waiting["meteredCalls"]), (17, 1))
        self.assertNotIn("providerHostWait", waiting)
        self.kill()
        self.age(2 * MINUTE)
        self.restart()
        self.wait_for("interrupted")
        with self.bridge(SECOND, fixture.FINAL) as replacement:
            self.assertEqual(replacement, [])
            self.api("taskResume", runId=saved["runId"], completed=1)
            done = self.wait_for("completed")
            self.assertEqual(len(replacement), 2)
        self.assertEqual((done["callsUsed"], done["meteredCalls"], done["reportedTokens"]), (3, 3, 51))
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])
        self.assertEqual(self.db.requests, [])

    def test_codex_retry_without_host_marker_still_requires_manual_resume(self):
        self.db.settings.update(codex="on")
        with self.bridge(fixture.FIRST):
            saved = self.checkpoint(codex=True, **REQUEST)
        # Reconstruct a due heartbeat wait with only its private marker lost.
        failed = saved["nextPhaseAt"]
        saved.update(providerRetries=1, providerFailedAt=failed,
                     providerRetryAt=failed + MINUTE, updated=failed)
        self.rows["task"] = json.dumps(saved)
        self.age(1442 * MINUTE)
        self.assert_idle_restart()
        with self.bridge(SECOND, fixture.FINAL) as host:
            self.assertEqual(self.api("taskStatus")["status"], "interrupted")
            self.assertEqual(host, [])
            self.api("taskResume", runId=saved["runId"], completed=1)
            done = self.wait_for("completed")
            self.assertEqual((len(host), done["callsUsed"]), (2, 3))
        self.assertEqual(self.replies(), [fixture.FIRST, SECOND, fixture.FINAL])

    def test_codex_published_request_never_replays_even_after_a_temporary_failure(self):
        self.db.settings.update(codex="on")
        with self.bridge(fixture.FIRST):
            self.due(codex=True)
        self.restart()
        self.waiting_for_codex()
        with self.bridge(lambda _: dict(ok=False)) as requests:
            failed = self.wait_for("failed")
            self.assertEqual((failed["completed"], failed["callsUsed"]), (1, 2))
            self.assertNotIn("providerRetryAt", failed)
            self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()

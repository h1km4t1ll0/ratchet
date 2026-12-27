"""Exercise durable background call limits with the isolated HTTP engine."""

import json
import time
import unittest
from concurrent.futures import Future
from threading import Event

import background_tasks as fixture


class ReservationRejected(Exception):
    pass


class RefusingStore(dict):
    def __setitem__(self, key, value):
        if key == "task" and json.loads(value).get("callsUsed") == 1:
            raise ReservationRejected
        super().__setitem__(key, value)


class RefusingPeer(fixture.Peer):
    def do_POST(self):
        try:
            super().do_POST()
        except ReservationRejected:
            self.server.rejected.set()
            self.respond({}, 503)


class TaskBudget(fixture.EngineFixture):
    def assert_budget(self, task, limit, used):
        self.assertEqual((task["callLimit"], task["callsUsed"]), (limit, used))
        # This provider omits usage. A successful response is not a token count.
        self.assertEqual((task["meteredCalls"], task["reportedTokens"]), (0, 0))

    def test_running_worker_cannot_follow_a_model_change_between_two_phases(self):
        first = "Evidence for the selected provider."
        entered, release = self.answer(first, hold=True)
        self.answer("Checked the saved evidence.")
        task = self.api("taskStart", **fixture.CHAT, callLimit=2)
        try:
            self.assertTrue(entered.wait(8))
            self.db.settings = dict(fixture.SETTINGS, model="replacement")
        finally:
            release.set()
        failed = self.wait_for("failed")
        self.assert_budget(failed, 2, 1)
        self.assertEqual(failed["completed"], 1)
        self.assertEqual(len(self.db.requests), 1)
        self.assertEqual(self.replies(), [first])
        self.api("taskResume", runId=task["runId"], completed=1)
        self.assert_budget(self.wait_for("completed"), 2, 2)
        self.assertEqual(self.db.requests[1]["model"], "replacement")
        self.assertIn(first, str(self.db.requests[1]["messages"]))

    def test_limit_must_cover_all_phases_and_fit_the_configured_steps(self):
        for limit in (-1, 0, 1, 5, 2.5, "3", True, None):
            with self.subTest(limit=limit):
                self.api("taskStart", reject=True, callLimit=limit, **fixture.CHAT)
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.db.requests, [])
        self.answer("One finding.")
        self.answer("Checked the finding.")
        started = self.api("taskStart", callLimit=4, callsUsed=1, reportedTokens=99, meteredCalls=1, **fixture.CHAT)
        self.assert_budget(started, 4, 0)
        self.assert_budget(self.wait_for("completed"), 4, 2)
        self.assertEqual(len(self.db.requests), 2)

    def test_inflight_call_survives_restart_and_a_higher_step_setting(self):
        self.answer("First report saved.")
        started, release = self.answer("Lost reply.", hold=True)
        task = self.api("taskStart", **fixture.CHAT)
        try:
            self.assertTrue(started.wait(8))
            self.assert_budget(task, 4, 0)
            self.assert_budget(self.api("taskStatus"), 4, 2)
            self.assert_budget(json.loads(self.db.records["test"]["task"]), 4, 2)
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            release.set()
        self.db.settings = dict(fixture.SETTINGS, steps="8")
        self.launch()
        paused = self.wait_for("interrupted")
        self.assertEqual((paused["runId"], paused["completed"]), (task["runId"], 1))
        self.assert_budget(paused, 4, 2)
        self.assertEqual(len(self.db.requests), 2)
        self.answer(fixture.tool("list", path="."))
        self.answer("Final report saved.")
        resumed = self.api("taskResume", runId=task["runId"], completed=1, callLimit=16,
                           callsUsed=0, reportedTokens=500, meteredCalls=1)
        self.assert_budget(resumed, 4, 2)
        self.assert_budget(self.wait_for("completed"), 4, 4)
        self.assertEqual(len(self.db.requests), 4)
        self.assertNotIn("tools", self.db.requests[-1])
        self.assertEqual(self.replies(), ["First report saved.", "Final report saved."])

    def test_stop_spends_a_call_and_cannot_borrow_another_tenants_budget(self):
        started, release = self.answer("Cancelled reply.", hold=True)
        run = self.api("taskStart", callLimit=2, **fixture.CHAT)["runId"]
        try:
            self.assertTrue(started.wait(8))
            self.assert_budget(self.api("taskStop", runId=run), 2, 1)
            stopped = self.wait_for("stopped")
            self.assertEqual(stopped["completed"], 0)
            self.assert_budget(stopped, 2, 1)
        finally:
            release.set()
        self.assert_released(time.monotonic())
        self.api("taskResume", reject=True, runId=run, completed=0)
        self.api("taskResume", reject=True, runId=run, completed=0, callLimit=4, callsUsed=0)
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(len(self.db.requests), 1)
        self.assertIsNone(self.api("taskStatus", fixture.OTHER))
        self.answer("Independent review.")
        self.answer("Independent summary.")
        self.api("taskStart", fixture.OTHER, callLimit=2, **fixture.CHAT)
        self.assert_budget(self.wait_for("completed", fixture.OTHER), 2, 2)
        self.assertEqual(len(self.db.requests), 3)
        for request in self.db.requests:
            self.assertNotIn("tools", request)
        self.assertEqual(self.api("state")["task"], stopped)
        self.assertEqual(self.replies(), [])

    def test_failed_provider_still_leaves_one_call_for_each_remaining_phase(self):
        self.answer(None)
        run = self.api("taskStart", callLimit=3, **fixture.CHAT)["runId"]
        failed = self.wait_for("failed")
        self.assertIn("503", failed["error"])
        self.assert_budget(failed, 3, 1)
        self.answer("Recovered first phase.")
        self.answer("Recovered second phase.")
        self.api("taskResume", runId=run, completed=0)
        self.assert_budget(self.wait_for("completed"), 3, 3)
        self.assertEqual(len(self.db.requests), 3)
        for request in self.db.requests[1:]:
            self.assertNotIn("tools", request)
        self.assertEqual(self.replies(), ["Recovered first phase.", "Recovered second phase."])

    def test_failed_reservation_prevents_provider_dispatch(self):
        self.db.rejected = Event()
        self.db.records["test"] = RefusingStore(self.db.records["test"])
        self.db.RequestHandlerClass = RefusingPeer
        self.api("taskStart", **fixture.CHAT)
        self.assertTrue(self.db.rejected.wait(8), "missing durable call reservation")
        self.assert_released(time.monotonic())
        task = self.api("taskStatus")
        self.assertIn(task["status"], ("failed", "interrupted"))
        self.assertEqual(task["completed"], 0)
        self.assert_budget(task, 4, 0)
        self.assertEqual(self.db.requests, [])
        self.assertEqual(self.replies(), [])

    def test_stale_reservation_never_reaches_the_provider(self):
        class StalePeer(fixture.Peer):
            def task_write(self, rows, data):
                if data["v"] and json.loads(data["v"])["callsUsed"] == 1:
                    return "stale"
                return super().task_write(rows, data)

        self.db.RequestHandlerClass = StalePeer
        started = self.api("taskStart", **fixture.CHAT)
        failed = self.wait_for("failed")
        for task in (started, failed):
            self.assertNotIn("revision", task)
            self.assert_budget(task, 4, 0)
        self.assertIn("progress changed", failed["error"])
        self.assertEqual(self.db.requests, [])
        self.assertEqual(self.replies(), [])

    def test_delayed_reservation_cannot_restore_an_old_attempt_after_restart(self):
        pending, release, outcome = Event(), Event(), Future()

        class DelayedPeer(fixture.Peer):
            def task_write(self, rows, data):
                if pending.is_set() or not data["v"] or json.loads(data["v"])["callsUsed"] != 1:
                    return super().task_write(rows, data)
                # Pause in transit, before the database checks the revision.
                pending.set()
                if not release.wait(30):
                    outcome.set_exception(TimeoutError("Reservation was never released"))
                    return "stale"
                result = super().task_write(rows, data)
                outcome.set_result(result)
                return result

        self.db.RequestHandlerClass = DelayedPeer
        try:
            run = self.api("taskStart", callLimit=2, **fixture.CHAT)["runId"]
            self.assertTrue(pending.wait(8), "missing first reservation")
            self.assertEqual(self.db.requests, [])
            self.process.kill()
            self.process.wait(timeout=5)
            self.launch()
            paused = self.wait_for("interrupted")
            self.assertEqual((paused["runId"], paused["completed"]), (run, 0))
            self.assert_budget(paused, 2, 0)
            self.answer("New first report.")
            self.answer("New final report.")
            self.api("taskResume", runId=run, completed=0)
            done = self.wait_for("completed")
            self.assertEqual(done["completed"], 2)
            self.assert_budget(done, 2, 2)
            saved = self.db.records["test"]["task"]
        finally:
            release.set()
        verdict = outcome.result(timeout=5)
        self.assertEqual(self.api("taskStatus"), done)
        self.assertEqual(self.db.records["test"]["task"], saved)
        self.assertEqual(verdict, "stale")
        self.assertEqual(self.replies(), ["New first report.", "New final report."])
        self.assertEqual(len(self.db.requests), 2)

    def test_only_a_wholly_legacy_record_can_start_accounting_at_resume(self):
        self.answer("Initial report.")
        self.answer(None)
        run = self.api("taskStart", **fixture.CHAT)["runId"]
        self.wait_for("failed")
        self.assert_released(time.monotonic())
        records = self.db.records["test"]
        task = json.loads(records["task"])
        for field in ("callLimit", "callsUsed", "meteredCalls", "reportedTokens"):
            broken = task.copy()
            del broken[field]
            records["task"] = json.dumps(broken)
            self.api("taskResume", reject=True, runId=run, completed=1)
            self.assertEqual(len(self.db.requests), 2)
        for field in ("callLimit", "callsUsed", "meteredCalls", "reportedTokens", "phaseUsage"):
            del task[field]
        task.pop("revision", None)
        records["task"] = json.dumps(task)
        self.assertNotIn("callLimit", self.api("taskStatus"))
        self.assertEqual(json.loads(records["task"]), task)
        self.answer("Recovered report.")
        resumed = self.api("taskResume", runId=run, completed=1, callLimit=90)
        self.assert_budget(resumed, 2, 0)
        self.assert_budget(self.wait_for("completed"), 2, 1)
        self.assertEqual(len(self.db.requests), 3)

    def test_saved_limit_must_cover_unfinished_phases_after_legacy_resume(self):
        reports = ["First finding.", "Second finding.", "Third finding."]
        for report in reports:
            self.answer(report)
        self.answer(None)
        run = self.api("taskStart", **dict(fixture.CHAT, phases=5))["runId"]
        self.assertEqual(self.wait_for("failed")["completed"], 3)
        self.assert_released(time.monotonic())
        records = self.db.records["test"]
        legacy = json.loads(records["task"])
        for field in ("callLimit", "callsUsed", "meteredCalls", "reportedTokens", "phaseUsage",
                      "revision", "dependencies", "evidence"):
            del legacy[field]
        records["task"] = json.dumps(legacy)

        # Only the last two phases count toward the new cap. At two
        # attempts per phase the resulting cap is less than five.
        self.answer(None)
        self.assert_budget(self.api("taskResume", runId=run, completed=3), 4, 0)
        paused = self.wait_for("failed")
        self.assertEqual(paused["completed"], 3)
        self.assert_budget(paused, 4, 1)
        self.assert_released(time.monotonic())
        original = records["task"]
        self.assertEqual(len(self.db.requests), 5)

        # Both caps cover the spent attempt. Only the second could have
        # covered the unfinished phases when accounting began.
        for limit in (1, 2):
            with self.subTest(limit=limit):
                records["task"] = json.dumps(dict(json.loads(original), callLimit=limit))
                before = records.copy()
                if limit == 1:
                    self.api("taskStatus", reject=True)
                else:
                    self.assert_budget(self.api("taskStatus"), 2, 1)
                self.api("taskResume", reject=True, runId=run, completed=3, callLimit=10)
                self.assertEqual(records, before)
                self.assertEqual(len(self.db.requests), 5)

        records["task"] = original
        self.answer("Fourth finding.")
        self.answer("Final report.")
        self.assert_budget(self.api("taskResume", runId=run, completed=3), 4, 1)
        self.assert_budget(self.wait_for("completed"), 4, 3)
        self.assertEqual(self.replies(), reports + ["Fourth finding.", "Final report."])
        self.assertEqual(len(self.db.requests), 7)

    def test_recovered_reply_spends_no_extra_call(self):
        saved, release = Event(), Event()
        self.db.pause_report = "First reply.", saved, release
        self.answer("First reply.")
        run = self.api("taskStart", **fixture.CHAT, callLimit=2)["runId"]
        try:
            self.assertTrue(saved.wait(8))
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            release.set()
        self.launch()
        recovered = self.api("taskStatus")
        self.assertEqual(recovered["completed"], 1)
        self.assert_budget(recovered, 2, 1)
        self.answer("Last reply.")
        self.api("taskResume", runId=run, completed=1)
        self.assert_budget(self.wait_for("completed"), 2, 2)
        self.assertEqual([r["messages"][-1]["role"] for r in self.db.requests], ["user", "user"])
        self.assertEqual(self.replies(), ["First reply.", "Last reply."])

    def test_delegate_shares_the_parent_budget_and_protects_the_last_phase(self):
        self.db.settings = dict(fixture.SETTINGS, steps="6", tools="delegate,list,read")
        self.answer(fixture.tool("delegate", input="Inspect the file list."))
        self.answer(fixture.tool("list", path="."))
        started, release = self.answer("Delegate findings.", hold=True)
        self.answer("Parent findings.")
        self.answer("Final summary.")
        self.api("taskStart", callLimit=5, **fixture.CHAT)
        try:
            self.assertTrue(started.wait(8))
            self.assert_budget(self.api("taskStatus"), 5, 3)
            self.assert_budget(json.loads(self.db.records["test"]["task"]), 5, 3)
        finally:
            release.set()
        self.assert_budget(self.wait_for("completed"), 5, 5)
        parent, child, child_answer, parent_answer, final = self.db.requests
        self.assertIn("delegate", [tool["function"]["name"] for tool in parent["tools"]])
        self.assertIn("Inspect the file list.", str(child["messages"]))
        self.assertIn("Delegate findings.", str(parent_answer["messages"]))
        for request in (child_answer, parent_answer, final):
            self.assertNotIn("tools", request)
        self.assertEqual(self.replies(), ["Parent findings.", "Final summary."])


if __name__ == "__main__":
    unittest.main()

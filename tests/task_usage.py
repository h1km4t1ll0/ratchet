"""Check phase accounting through the HTTP task controls and durable checkpoints."""

import json
from threading import Event
import unittest

import task_parallel as parallel
import task_restart as restart
import task_review as review
from background_tasks import ADMIN, CHAT, OTHER, tool
from task_pair_recovery import PairPeer


def usage(calls=0, metered=0, tokens=0):
    return dict(callsUsed=calls, meteredCalls=metered, reportedTokens=tokens)


EMPTY = usage()
UNMETERED = usage(1)


class UsageChecks:
    def assert_breakdown(self, task, *phases):
        self.assertNotIn("workerUsage", task)
        self.assertEqual(task["phases"], len(phases))
        self.assertEqual(task["phaseUsage"], list(phases))
        for key in EMPTY:
            total = 0
            for entry in task["phaseUsage"]:
                self.assertIs(type(entry[key]), int)
                total += entry[key]
            self.assertEqual(task[key], total, key)

    def assert_current(self, *phases):
        # Call only at a provider barrier or a stable checkpoint.
        task = self.api("taskStatus")
        self.assert_breakdown(task, *phases)
        self.assertEqual(self.api("state")["task"], task)
        saved = json.loads(self.db.records["test"]["task"])
        self.assertEqual(saved["runId"], task["runId"])
        self.assert_breakdown(saved, *phases)
        return task


class MeteredPeer(restart.RestartPeer):
    """Supply optional provider measurements by request number for serial work."""

    def respond(self, obj, code=200, pause=None):
        if self.path == "/model" and code == 200:
            count = self.server.tokens.get(len(self.server.requests))
            if count is not None:
                obj["usage"] = dict(total_tokens=count)
        super().respond(obj, code, pause)


class TaskUsage(UsageChecks, restart.RestartFixture):
    def setUp(self):
        super().setUp()
        self.db.RequestHandlerClass = MeteredPeer
        self.db.tokens = {}

    def test_reserved_missing_zero_and_invalid_usage_are_distinct(self):
        self.db.tokens = {1: 29, 3: 0, 4: 2**32}
        first, release = self.answer(restart.FIRST, hold=True)
        self.answer("No usage supplied.")
        self.answer("The provider reported zero tokens.")
        self.answer(restart.FINAL)
        started = self.api("taskStart", **dict(CHAT, phases=4), callLimit=4)
        try:
            self.assert_breakdown(started, EMPTY, EMPTY, EMPTY, EMPTY)
            self.assertTrue(first.wait(8))
            self.assert_breakdown(json.loads(self.db.initial["task"]), EMPTY, EMPTY, EMPTY, EMPTY)
            self.assert_current(UNMETERED, EMPTY, EMPTY, EMPTY)
            self.assertIsNone(self.api("taskStatus", OTHER))
        finally:
            release.set()
        self.wait_for("completed")
        self.assert_current(usage(1, 1, 29), UNMETERED, usage(1, 1, 0), UNMETERED)
        self.assertEqual(len(self.db.requests), 4)
        self.assertEqual([json.loads(line)["tokens"] for line in self.rows["usage"].splitlines()],
                         [29, None, 0, None])

    def test_statistics_and_task_usage_share_the_inclusive_report_limit(self):
        limit = 2**32 - 1
        self.db.tokens = {1: limit, 2: limit + 1}
        self.answer(restart.FIRST)
        self.answer(restart.FINAL)
        self.api("taskStart", **CHAT, callLimit=2)
        self.wait_for("completed")
        self.assert_current(usage(1, 1, limit), UNMETERED)
        self.assertEqual([json.loads(line)["tokens"] for line in self.rows["usage"].splitlines()],
                         [limit, None])

    def test_parent_and_delegate_calls_share_the_research_phase(self):
        self.db.settings.update(steps="6", tools="delegate,list,read")
        self.db.tokens = {1: 11, 2: 17, 4: 23, 5: 31}
        self.answer(tool("delegate", input="Inspect the file list."))
        self.answer(tool("list", path="."))
        child, release = self.answer("Delegate findings.", hold=True)
        self.answer(restart.FIRST)
        self.answer(restart.FINAL)
        self.api("taskStart", **CHAT, callLimit=5)
        try:
            self.assertTrue(child.wait(8))
            self.assert_current(usage(3, 2, 28), EMPTY)
        finally:
            release.set()
        self.wait_for("completed")
        self.assert_current(usage(4, 3, 51), usage(1, 1, 31))
        self.assertEqual(self.replies(), [restart.FIRST, restart.FINAL])
        self.assertEqual(len(self.db.requests), 5)
        self.assertIn("Delegate findings.", str(self.db.requests[3]["messages"]))

    def test_failed_call_stays_in_its_phase_across_restart_and_manual_retry(self):
        self.db.tokens = {1: 701, 3: 59}
        self.answer(restart.FIRST)
        self.answer(None)
        run = self.api("taskStart", **dict(CHAT, phases=3), callLimit=4, autoResume=1)["runId"]
        failed = self.wait_for("failed")
        self.assertIn("503", failed["error"])
        previous = usage(1, 1, 701), UNMETERED, EMPTY
        self.assert_current(*previous)
        self.kill()
        self.assert_idle_restart("failed")
        self.assert_current(*previous)
        self.answer("Checked the examples.")
        self.answer(restart.FINAL)
        resumed = self.api("taskResume", runId=run, completed=1, phaseUsage=[EMPTY] * 3, callsUsed=0)
        self.assert_breakdown(resumed, *previous)
        self.wait_for("completed")
        done = self.assert_current(previous[0], usage(2, 1, 59), UNMETERED)
        self.assertEqual(done["callsUsed"], done["callLimit"])
        self.assertEqual(len(self.db.requests), 4)

    def test_lost_report_acknowledgement_does_not_charge_the_recovered_phase_twice(self):
        self.db.tokens = {1: 101, 2: 37}
        self.answer(restart.FIRST)
        saved, release = Event(), Event()
        self.db.pause_report = restart.FIRST, saved, release
        try:
            run = self.api("taskStart", **CHAT, autoResume=1, callLimit=2)["runId"]
            self.assertTrue(saved.wait(8))
            self.kill()
        finally:
            release.set()
        original = json.loads(self.rows["task"])
        self.assertEqual(original["completed"], 0)
        self.assert_breakdown(original, usage(1, 1, 101), EMPTY)
        last, finish = self.answer(restart.FINAL, hold=True)
        self.restart()
        try:
            self.assertTrue(last.wait(8), "Recovery required a status poll")
            current = self.assert_current(usage(1, 1, 101), UNMETERED)
            self.assertEqual((current["runId"], current["completed"]), (run, 1))
        finally:
            finish.set()
        self.wait_for("completed")
        self.assert_current(usage(1, 1, 101), usage(1, 1, 37))
        self.assertEqual(self.replies(), [restart.FIRST, restart.FINAL])
        self.assertEqual(len(self.db.requests), 2)

    def test_receipt_without_a_charge_in_its_own_phase_cannot_advance_on_boot_or_inspection(self):
        middle = "Checked the examples."
        self.db.tokens = {1: 41, 2: 43, 3: 47}
        self.answer(restart.FIRST)
        self.answer(middle)
        saved, release = Event(), Event()
        self.db.pause_report = middle, saved, release
        try:
            run = self.api("taskStart", **dict(CHAT, phases=3), autoResume=1, callLimit=4)["runId"]
            self.assertTrue(saved.wait(8))
            self.kill()
        finally:
            release.set()
        original = self.rows["task"]
        record = json.loads(original)
        self.assertEqual((record["active"], record["completed"]), (1, 1))
        self.assert_breakdown(record, usage(1, 1, 41), usage(1, 1, 43), EMPTY)
        # A worker can be active before it reserves a call. Keep both
        # aggregate charges and the real receipt but attribute both calls
        # to phase one, leaving phase two without a reservation.
        record["phaseUsage"] = [usage(2, 2, 84), EMPTY, EMPTY]
        self.rows["task"] = json.dumps(record)
        before = self.rows.copy()
        self.assert_idle_restart(status=None)
        paused = self.assert_current(*record["phaseUsage"])
        self.assertEqual((paused["status"], paused["completed"]), ("interrupted", 1))
        self.api("taskResume", runId=run, completed=2, reject=True)
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), 2)

        # Restore just the attribution. The very same receipt can now
        # close phase two, and only the synthesis should be billed.
        self.kill()
        self.rows["task"] = original
        last, _ = self.answer(restart.FINAL)
        self.restart()
        self.assertTrue(last.wait(8))
        self.wait_for("completed")
        self.assert_current(usage(1, 1, 41), usage(1, 1, 43), usage(1, 1, 47))
        self.assertEqual(self.replies(), [restart.FIRST, middle, restart.FINAL])
        self.assertEqual(len(self.db.requests), 3)

    def test_legacy_aggregate_checkpoint_stays_aggregate_only_after_automatic_resume(self):
        self.db.tokens = {1: 47, 2: 59}
        saved = self.checkpoint()
        del saved["phaseUsage"]
        self.rows["task"] = json.dumps(saved)
        last, release = self.answer(restart.FINAL, hold=True)
        self.restart()
        try:
            self.assertTrue(last.wait(8))
            self.assert_aggregate_only(usage(2, 1, 47))
        finally:
            release.set()
        self.wait_for("completed")
        self.assert_aggregate_only(usage(2, 2, 106))
        self.assertEqual(len(self.db.requests), 2)

    def test_pre_budget_resume_cannot_invent_measurements_for_previous_phases(self):
        self.db.tokens = {1: 47, 2: 59}
        saved = self.checkpoint(opt_in=False)
        for field in ("callLimit", "phaseUsage", *EMPTY):
            del saved[field]
        self.rows["task"] = json.dumps(saved)
        self.assert_idle_restart()
        self.answer(restart.FINAL)
        resumed = self.api("taskResume", runId=saved["runId"], completed=1)
        self.assertNotIn("phaseUsage", resumed)
        self.assertEqual(resumed["callsUsed"], 0)
        self.wait_for("completed")
        self.assert_aggregate_only(usage(1, 1, 59))
        self.assertEqual(self.replies(), [restart.FIRST, restart.FINAL])

    def assert_aggregate_only(self, expected):
        for task in (self.api("taskStatus"), self.api("state")["task"], json.loads(self.rows["task"])):
            self.assertNotIn("phaseUsage", task)
            self.assertEqual({key: task[key] for key in EMPTY}, expected)

    def assert_rejected(self, record):
        self.rows["task"] = json.dumps(record)
        before, calls = self.rows.copy(), len(self.db.requests)
        self.api("taskStatus", reject=True)
        self.api("taskResume", runId=record["runId"], completed=record["completed"], reject=True)
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), calls)

    def test_only_development_missions_can_own_worker_usage(self):
        self.db.tokens = {1: 41}
        saved = self.checkpoint(opt_in=False)
        self.assert_idle_restart()
        for rows in ([usage(1, 1, 41)] + [EMPTY] * 4, [], None):
            with self.subTest(rows=rows):
                self.assert_rejected(dict(saved, workerUsage=rows))

    def test_partial_or_malformed_usage_cannot_fall_back_to_aggregate_accounting(self):
        self.db.tokens = {1: 41}
        saved = self.checkpoint()
        first = usage(1, 1, 41)
        self.assert_breakdown(saved, first, EMPTY)
        self.rows["task"] = json.dumps(dict(saved, phaseUsage=None))
        self.assert_idle_restart(status=None)
        for invalid in (None, {}, "[]", [], [first], [first, EMPTY, EMPTY], [first, None], [first, []]):
            with self.subTest(value=invalid):
                self.assert_rejected(dict(saved, phaseUsage=invalid))
        for key in EMPTY:
            missing = {name: count for name, count in first.items() if name != key}
            with self.subTest(missing=key):
                self.assert_rejected(dict(saved, phaseUsage=[missing, EMPTY]))
            for value in (None, True, str(first[key]), -1, 0.5):
                with self.subTest(field=key, value=value):
                    broken = dict(first, **{key: value})
                    self.assert_rejected(dict(saved, phaseUsage=[broken, EMPTY]))
        # A breakdown without any aggregate budget is not a legacy record.
        unbudgeted = {k: v for k, v in saved.items() if k not in ("callLimit", *EMPTY)}
        self.assert_rejected(unbudgeted)

    def test_each_phase_must_be_plausible_even_when_the_aggregate_is_valid(self):
        self.db.tokens = {1: 5, 2: 17}
        self.answer(restart.FIRST)
        self.answer("Confirmed the issue.")
        request = dict(CHAT, phases=3, autoResume=1, callLimit=4)
        self.crash_after_save(ADMIN, request, dict(completed=2))
        saved = json.loads(self.rows["task"])
        first, second = usage(1, 1, 5), usage(1, 1, 17)
        self.assert_breakdown(saved, first, second, EMPTY)
        # A total of two paid calls cannot explain a completed phase with none.
        missing = dict(saved, phaseUsage=[usage(2, 2, 22), EMPTY, EMPTY])
        self.rows["task"] = json.dumps(missing)
        self.assert_idle_restart(status=None)
        self.assert_rejected(missing)
        for label, changes in (
            ("calls do not sum", dict(callsUsed=3)),
            ("metered calls do not sum", dict(meteredCalls=1)),
            ("tokens do not sum", dict(reportedTokens=23)),
            ("more measurements than calls", dict(phaseUsage=[usage(1, 2, 22), UNMETERED, EMPTY])),
            ("tokens without measurement", dict(meteredCalls=1, phaseUsage=[usage(1, 0, 5), second, EMPTY])),
            ("one oversized measurement", dict(reportedTokens=2**32,
                                               phaseUsage=[usage(1, 1, 2**32), usage(1, 1), EMPTY])),
        ):
            with self.subTest(case=label):
                self.assert_rejected(dict(saved, **changes))

    def test_forged_future_serial_usage_cannot_authorize_startup_or_resume(self):
        self.db.tokens = {1: 41, 2: 43, 3: 47}
        saved = self.checkpoint(phases=3, callLimit=4)
        # Keep a sufficient budget for both remaining calls. Only the
        # premature charge to phase three should make this record invalid.
        broken = dict(saved, callsUsed=2, phaseUsage=[usage(1, 1, 41), EMPTY, UNMETERED])
        self.rows["task"] = json.dumps(broken)
        self.assert_idle_restart(status=None)
        self.assert_rejected(broken)
        self.kill()
        self.rows["task"] = json.dumps(saved)
        second, _ = self.answer("Confirmed the issue.")
        self.answer(restart.FINAL)
        self.restart()
        self.assertTrue(second.wait(8))
        self.wait_for("completed")
        self.assert_current(usage(1, 1, 41), usage(1, 1, 43), usage(1, 1, 47))
        self.assertEqual(len(self.db.requests), 3)


class ParallelUsage(UsageChecks, restart.RestartFixture):
    script = parallel.ParallelTasks.script
    progress = parallel.ParallelTasks.progress
    start_pair = parallel.ParallelTasks.start_pair
    assert_usage = parallel.ParallelTasks.assert_usage
    assert_reports = parallel.ParallelTasks.assert_reports

    def test_nonadjacent_partner_keeps_its_tool_calls_when_the_primary_retries(self):
        self.db.RequestHandlerClass = PairPeer
        self.db.scripts = {}
        plan = ("1. Plan\n2. Inspect code [after 1]\n3. Check code [after 2]\n"
                f"4. Inspect docs [after 1]\n5. Review\n\n{parallel.ROOT}")
        (self.root / "workspace" / "docs.txt").write_text("The example needs an update.")
        left = self.script(2, "Unconfirmed answer.", 11, hold=True)
        right = self.script(4, tool("read", path="docs.txt"), 13, hold=True)
        self.script(4, parallel.B, 19)
        run = self.start_pair(left, right, 7, plan=plan, partner=4)
        planner, partner = usage(1, 1, 7), usage(2, 2, 32)
        pending = planner, UNMETERED, EMPTY, partner, EMPTY
        try:
            self.assert_current(planner, UNMETERED, EMPTY, UNMETERED, EMPTY)
            right.release.set()
            self.progress(staged=4)
            self.assert_current(*pending)
            self.assert_reports(run, [plan])
            self.kill()
        finally:
            left.release.set()
            right.release.set()
        self.assertTrue(left.finished.wait(5))
        self.assert_idle_restart()
        self.assertEqual(self.assert_current(*pending)["staged"], 4)
        self.script(2, parallel.A, 17)
        self.script(3, "Confirmed retries.", 23)
        final = self.script(5, parallel.FINAL, 29, hold=True)
        resumed = self.api("taskResume", runId=run, completed=1)
        self.assert_breakdown(resumed, *pending)
        prefix = planner, usage(2, 1, 17), usage(1, 1, 23), partner
        try:
            self.assertTrue(final.started.wait(8))
            self.assert_current(*prefix, UNMETERED)
        finally:
            final.release.set()
        self.wait_for("completed")
        self.assert_current(*prefix, usage(1, 1, 29))
        self.assertEqual(self.db.requests[3:], [4, 2, 3, 5])
        self.assert_reports(run, [plan, parallel.A, "Confirmed retries.", parallel.B, parallel.FINAL])


class ReviewUsage(UsageChecks, review.ReviewFixture):
    def test_drafting_review_repair_and_recheck_all_belong_to_the_final_phase(self):
        self.answer(review.FINDING)
        self.answer(review.DRAFT)
        self.answer(review.REVISE)
        correcting, fix = self.answer(review.FIXED, hold=True)
        checking, approve = self.answer(review.PASS, hold=True)
        self.start(5)
        first = usage(1, 1, 17)
        try:
            self.assertTrue(correcting.wait(8))
            task = self.assert_current(first, usage(3, 2, 34))
            self.assert_review(task, "repairing", 0)
            self.assert_private(task, review.DRAFT)
            fix.set()
            self.assertTrue(checking.wait(8))
            task = self.assert_current(first, usage(4, 3, 51))
            self.assert_review(task, "checking", 1)
            self.assert_private(task, review.FIXED)
        finally:
            fix.set()
            approve.set()
        self.wait_for("completed")
        done = self.assert_current(first, usage(4, 4, 68))
        self.assert_approved(done, review.FIXED, repairs=1)
        before, _, batch = self.db.captures[0]
        for row in (before, batch.split("\n", 1)[0]):
            self.assert_breakdown(json.loads(row), first, usage(4, 4, 68))
        self.assertEqual(len(self.db.requests), 5)


if __name__ == "__main__":
    unittest.main()

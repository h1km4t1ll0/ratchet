"""Recover a parallel pair after the first report commits but its acknowledgement is lost."""

import fcntl
import json
from threading import Event
import unittest

import task_parallel as parallel
import task_restart as restart
from task_parallel import A, B, FINAL, PLAN, ROOT


LATE = "Unconfirmed documentation result."


class PairPeer(parallel.PhasePeer, restart.RestartPeer):
    """Route replies by phase and observe the engine's startup scan."""


class TaskPairRecovery(restart.RestartFixture):
    script = parallel.ParallelTasks.script
    progress = parallel.ParallelTasks.progress
    assert_usage = parallel.ParallelTasks.assert_usage
    assert_reports = parallel.ParallelTasks.assert_reports

    def setUp(self):
        super().setUp()
        self.db.RequestHandlerClass = PairPeer
        self.db.scripts = {}

    def crash_during_pair(self, *, staged, automatic, primary_first=False):
        self.script(1, PLAN, 7)
        first = self.script(2, A, 11, hold=True)
        partner = self.script(3, B if staged else LATE, 13, hold=True)
        # Leave exactly enough attempts for the unfinished work after restart.
        request = dict(restart.CHAT, phases=4, parallelism=2, callLimit=4 if staged else 5)
        if automatic:
            request["autoResume"] = 1
        run = self.api("taskStart", **request)["runId"]
        self.assertTrue(first.started.wait(6), "Missing first researcher")
        self.assertTrue(partner.started.wait(6), "The two researchers did not overlap")
        self.assertCountEqual(self.db.requests, [1, 2, 3])
        live = self.api("taskStatus")
        self.assertEqual((live["runId"], live["partner"]), (run, 3))
        self.assert_usage(live, 1, 3, 1, 7)

        if staged and not primary_first:
            partner.release.set()
            self.assert_usage(self.progress(staged=3), 1, 3, 2, 20)
            self.assert_reports(run, [PLAN])

        # The database peer pauses after the chat append becomes visible. The
        # engine cannot know the result of that write before it is killed.
        saved, release = Event(), Event()
        self.db.pause_report = A, saved, release
        try:
            first.release.set()
            self.assertTrue(saved.wait(8), "The first report never reached chat")
            self.assert_reports(run, [PLAN, A])
            if primary_first:
                partner.release.set()
                self.assert_usage(self.progress(staged=3), 1, 3, 3, 31)
            if not staged:
                self.assertFalse(partner.finished.is_set())
            self.kill()
        finally:
            release.set()
            partner.release.set()
        self.assertTrue(partner.finished.wait(5))
        return run

    def assert_manual_resume_required(self, run, *, staged):
        self.restart()
        self.assertEqual(len(self.db.requests), 3)
        paused = self.wait_for("interrupted")
        self.assertEqual(paused["runId"], run)
        self.assert_usage(paused, 2, 3, 3 if staged else 2, 31 if staged else 18)
        if staged:
            self.assertNotIn("autoResume", paused)
            self.assertEqual(paused["staged"], 3)
        else:
            self.assertEqual(paused["autoResume"], 1)
            self.assertFalse(paused.get("staged"))
        self.assert_reports(run, [PLAN, A])
        # A tab that only saw the plan cannot authorize another request.
        self.api("taskResume", runId=run, completed=1, reject=True)
        self.assertEqual(self.api("taskStatus"), paused)
        self.assertEqual(len(self.db.requests), 3)

    def assert_finished_once(self, run, final, remaining):
        done = self.wait_for("completed")
        self.assertEqual(done["runId"], run)
        self.assert_usage(done, 4, 3 + len(remaining), 4, 54)
        self.assertEqual(done["callLimit"], done["callsUsed"])
        self.assertFalse(done.get("staged"))
        self.assertEqual(self.db.requests[3:], remaining)
        rows = self.assert_reports(run, [PLAN, A, B, FINAL])
        # A manual primary retry gets its own header. The lost request
        # left its first header in chat without a matching report.
        headers = [1, 2, 2, 3, 4] if remaining == [2, 4] else [1, 2, 3, 4]
        self.assertEqual([row["phase"] for row in rows if row.get("taskRun") == run], headers)
        prompt = final.request["messages"][-1]["content"]
        for finding in (ROOT, A, B):
            self.assertIn(finding, prompt)
        self.assertNotIn(LATE, prompt)

    def test_inflight_partner_requires_consent_to_retry_only_the_missing_report(self):
        run = self.crash_during_pair(staged=False, automatic=True)
        self.assert_manual_resume_required(run, staged=False)
        retry = self.script(3, B, 13)
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished_once(run, final, [3, 4])
        self.assertNotIn(A, str(retry.request["messages"]))
        self.assertNotIn(LATE, str(retry.request["messages"]))

    def test_inflight_primary_requires_consent_despite_available_budget(self):
        self.script(1, PLAN, 7)
        first = self.script(2, LATE, 101, hold=True)
        partner = self.script(3, B, 13, hold=True)
        run = self.api("taskStart", id="notes", prompt=restart.GOAL, phases=4,
                       parallelism=2, callLimit=5, autoResume=1)["runId"]
        try:
            self.assertTrue(first.started.wait(6) and partner.started.wait(6))
            partner.release.set()
            self.assert_usage(self.progress(staged=3), 1, 3, 2, 20)
            self.kill()
        finally:
            first.release.set()
        before = self.rows.copy()
        self.restart()
        self.assertEqual(self.rows, before)
        paused = self.wait_for("interrupted")
        self.assert_usage(paused, 1, 3, 2, 20)
        self.assertEqual(paused["staged"], 3)
        self.assert_reports(run, [PLAN])
        self.assertEqual(len(self.db.requests), 3)
        self.script(2, A, 11)
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=1)
        self.assert_finished_once(run, final, [2, 4])

    def test_opted_in_restart_publishes_the_staged_partner_and_runs_only_synthesis(self):
        run = self.crash_during_pair(staged=True, automatic=True)
        final = self.script(4, FINAL, 23, hold=True)
        self.restart()
        try:
            # Even a status read could trigger recovery. Wait for synthesis first.
            self.assertTrue(final.started.wait(8), "Startup did not continue the fully saved pair")
            self.assertEqual(self.db.requests[3:], [4])
            self.assert_reports(run, [PLAN, A, B])
            self.assert_usage(self.api("taskStatus"), 3, 4, 3, 31)
        finally:
            final.release.set()
        self.assert_finished_once(run, final, [4])

    def test_without_opt_in_manual_resume_reuses_both_saved_reports(self):
        run = self.crash_during_pair(staged=True, automatic=False)
        self.assert_manual_resume_required(run, staged=True)
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished_once(run, final, [4])

    def test_primary_can_be_durable_before_the_partner_finishes(self):
        run = self.crash_during_pair(staged=True, automatic=True, primary_first=True)
        final = self.script(4, FINAL, 23)
        self.restart()
        self.assertTrue(final.started.wait(8))
        self.assert_finished_once(run, final, [4])

    def test_polling_before_discovery_keeps_the_saved_pair_eligible_for_restart(self):
        run = self.crash_during_pair(staged=True, automatic=True)
        final = self.script(4, FINAL, 23)
        self.restart(gated=True)
        try:
            before = self.rows.copy()
            self.api("taskResume", runId=run, completed=1, reject=True)
            self.api("taskStart", **restart.CHAT, runId=run, completed=1, staged=3, reject=True)
            for pending in (self.api("taskStatus"), self.api("state")["task"], self.api("taskStatus")):
                self.assert_public(pending)
                self.assertEqual((pending["runId"], pending["status"], pending["staged"]), (run, "running", 3))
                self.assertEqual((pending["callsUsed"], pending["reportedTokens"]), (3, 31))
            self.assert_reports(run, [PLAN, A])
            self.assertEqual(self.rows, before)
            self.assertEqual(len(self.db.requests), 3)
        finally:
            self.db.scan_gate[1].set()
        self.assertTrue(final.started.wait(8), "Early polling prevented automatic recovery")
        self.assert_finished_once(run, final, [4])

    def test_stop_before_discovery_closes_the_pair_without_launching_synthesis(self):
        run = self.crash_during_pair(staged=True, automatic=True)
        self.restart(gated=True)
        try:
            stopped = self.api("taskStop", runId=run)
            self.assertEqual((stopped["status"], stopped["completed"], stopped["staged"]), ("stopped", 2, 3))
        finally:
            self.db.scan_gate[1].set()
        self.assertTrue(self.db.scanned.wait(8))
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(len(self.db.requests), 3)
        self.assert_reports(run, [PLAN, A])
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished_once(run, final, [4])

    def test_only_one_bound_receipt_per_worker_can_close_a_join_at_boot(self):
        run = self.crash_during_pair(staged=True, automatic=True)
        saved = json.loads(self.rows["task"])
        self.assertEqual(saved["held"]["attempt"], saved["attempt"])
        transcript = self.rows["sessions/notes"]
        rows = transcript.splitlines(keepends=True)
        primary = json.loads(rows[-1])
        self.assertEqual(primary["content"], A)
        prefix = "".join(rows[:-1])

        def altered(**change):
            return prefix + json.dumps(dict(primary, **change)) + "\n"

        # A legacy held report lacks its own attempt. Neither a missing
        # identifier nor a mismatched one can authorize a background call.
        legacy = saved["held"].copy()
        del legacy["attempt"]
        other = "a" * 32 if saved["attempt"] != "a" * 32 else "b" * 32
        for label, held, history in (
            ("legacy", legacy, transcript),
            ("sibling", dict(legacy, attempt=other), transcript),
            ("duplicate", saved["held"], transcript + rows[-1]),
            ("missing", saved["held"], prefix),
            ("wrong attempt", saved["held"], altered(attempt=other)),
            ("wrong run", saved["held"], altered(taskReport="unrelated")),
            ("wrong phase", saved["held"], altered(base=0)),
            ("tool decision", saved["held"], altered(decision="pending")),
        ):
            with self.subTest(case=label):
                self.rows["task"] = json.dumps(dict(saved, held=held))
                self.rows["sessions/notes"] = history
                before = self.rows.copy()
                self.restart()
                try:
                    self.assertEqual(self.rows, before)
                    self.assertEqual(len(self.db.requests), 3)
                finally:
                    self.kill()

        self.rows["task"] = json.dumps(dict(saved, held=legacy))
        self.rows["sessions/notes"] = transcript
        self.restart()
        paused = self.wait_for("interrupted")
        self.assert_usage(paused, 2, 3, 3, 31)
        self.assertNotIn("held", paused)
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished_once(run, final, [4])

    def test_changed_route_or_deleted_chat_cannot_reconcile_a_pair(self):
        self.crash_during_pair(staged=True, automatic=True)
        original = self.env["RATCHET_URL"]
        saved = self.rows.copy()
        for reason in ("route", "deleted"):
            with self.subTest(reason=reason):
                if reason == "route":
                    self.env["RATCHET_URL"] = original + "?new"
                else:
                    del self.rows["titles/notes"]
                before = self.rows.copy()
                self.restart()
                try:
                    self.assertEqual(self.rows, before)
                    self.assertEqual(len(self.db.requests), 3)
                finally:
                    self.kill()
                    self.env["RATCHET_URL"] = original
                    self.rows.update(saved)

    def test_crash_after_closing_the_pair_reuses_the_new_boundary(self):
        run = self.crash_during_pair(staged=True, automatic=True)
        entered, release = Event(), Event()
        self.db.pause_checkpoint = dict(completed=2, staged=3), entered, release
        try:
            self.launch("me")
            self.assertTrue(entered.wait(8), "No durable join checkpoint")
            self.kill()
        finally:
            release.set()
        self.assertEqual(len(self.db.requests), 3)
        saved = json.loads(self.rows["task"])
        self.assertEqual((saved["active"], saved["attempt"], saved["evidence"]), (0, "", [ROOT, A]))
        final = self.script(4, FINAL, 23)
        self.restart()
        self.assertTrue(final.started.wait(8))
        self.assert_finished_once(run, final, [4])

    def test_stop_during_workspace_wait_preserves_both_reports_for_manual_resume(self):
        run = self.crash_during_pair(staged=True, automatic=True)
        with (self.root / ".ratchet/default-lock").open("a") as workspace:
            fcntl.flock(workspace, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.restart()
            waiting = self.progress(status="running", waitingForWorkspace=1)
            self.assertEqual((waiting["runId"], waiting["staged"], waiting["callsUsed"]), (run, 3, 3))
            self.assert_reports(run, [PLAN, A])
            self.api("taskStop", runId="different", reject=True)
            self.api("taskStop", runId=run)
            stopped = self.wait_for("stopped")
            self.assert_usage(stopped, 2, 3, 3, 31)
            self.assertEqual(stopped["staged"], 3)
            self.assertNotIn("waitingForWorkspace", stopped)
        self.api("taskResume", runId=run, completed=1, reject=True)
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(len(self.db.requests), 3)
        self.assert_reports(run, [PLAN, A])
        final = self.script(4, FINAL, 23)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished_once(run, final, [4])


if __name__ == "__main__":
    unittest.main()

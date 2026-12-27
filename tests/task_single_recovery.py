"""Recover a single worker's committed report after the engine loses the append acknowledgement."""

import json
from threading import Event
import unittest

import task_pair_recovery as pair
import task_restart as fixture
from background_tasks import tool


ROOT = "Inventory recorded seven open issues."
PLAN = f"1. Plan\n2. Check code [after 1]\n3. Check docs [after 1]\n4. Summarize\n\n{ROOT}"
CODE = "The code covers six cases."
DOCS = "The documentation names five cases."
FINAL = "Update the documentation and investigate the remaining issue."
REPORTS = [PLAN, CODE, DOCS, FINAL]
CHAT_KEY = "sessions/notes"


class TaskSingleRecovery(fixture.RestartFixture):
    def crash_after_append(self, phase, reports=REPORTS, *, automatic=True, codex=False, **options):
        request = dict(fixture.CHAT, phases=len(reports), callLimit=len(reports))
        if automatic:
            request["autoResume"] = 1
        request.update(options)
        if not codex:
            for answer in reports[:phase]:
                self.answer(answer)
        saved, release = Event(), Event()
        self.db.pause_report = reports[phase - 1], saved, release
        try:
            run = self.api("taskStart", **request)["runId"]
            self.assertTrue(saved.wait(8), f"Phase {phase} did not reach chat")
            self.assertEqual(self.replies(), reports[:phase])
            self.kill()
        finally:
            release.set()
        record = json.loads(self.rows["task"])
        self.assertEqual((record["completed"], record["callsUsed"]), (phase - 1, phase))
        self.assertEqual(len(self.db.requests), 0 if codex else phase)
        return run

    def assert_finished(self, run, reports=REPORTS, *, calls=None):
        expected = len(reports) if calls is None else calls
        task = self.wait_for("completed")
        self.assertEqual((task["runId"], task["completed"], task["callsUsed"]), (run, len(reports), expected))
        self.assertEqual(len(self.db.requests), expected)
        rows = self.api("messages", id="notes")
        headers = [row["phase"] for row in rows if row.get("taskRun") == run]
        replies = [row for row in rows if row["role"] == "assistant"]
        self.assertEqual(headers, list(range(1, len(reports) + 1)))
        self.assertEqual([(r["taskReport"], r["base"], r["content"]) for r in replies],
                         [(run, i, report) for i, report in enumerate(reports)])
        return task

    def test_planner_rebuilds_evidence_and_dependency_links_before_the_next_request(self):
        run = self.crash_after_append(1)
        second, _ = self.answer(CODE)
        self.answer(DOCS)
        self.answer(FINAL)
        self.restart()
        self.assertTrue(second.wait(8), "Recovery required a status poll")
        done = self.assert_finished(run)
        self.assert_public(done)
        self.assertEqual(done["outline"], ["Plan", "Check code", "Check docs", "Summarize"])
        self.assertEqual(done["dependencies"], [[], [1], [1], [1, 2, 3]])
        self.assertEqual(json.loads(self.rows["task"])["evidence"], [ROOT, CODE, DOCS, FINAL])
        prompts = [request["messages"][-1]["content"] for request in self.db.requests]
        self.assertIn(ROOT, prompts[1])
        self.assertIn(ROOT, prompts[2])
        self.assertNotIn(CODE, prompts[2])
        for finding in (ROOT, CODE, DOCS):
            self.assertIn(finding, prompts[3])

    def test_lose_every_report_and_recovery_ack_in_one_twelve_phase_run(self):
        plan = "\n".join(f"{n}. Inspect part {n}" for n in range(1, 13))
        reports = [f"Finding from part {n}." for n in range(1, 12)] + [FINAL]
        reports[0] = plan + "\n\n" + reports[0]
        run = self.crash_after_append(1, reports)
        attempts = set()
        for phase in range(1, 13):
            active = json.loads(self.rows["task"])
            attempts.add(active["attempt"])
            self.assertTrue(active["attempt"])
            self.assertEqual(len(attempts), phase)
            self.assertEqual((active["completed"], active["callsUsed"]), (phase - 1, phase))
            self.assertEqual(len(self.db.requests), phase)
            transcript = self.rows[CHAT_KEY]
            if phase == 12:
                break  # Recovery of the final reply has no further worker to start.

            # Stop the boot scanner after its commit, before it can launch a worker.
            saved, release = Event(), Event()
            self.db.pause_checkpoint = dict(completed=phase), saved, release
            try:
                self.launch("me")
                self.assertTrue(saved.wait(8), f"Missing recovery checkpoint {phase}")
                self.kill()
            finally:
                release.set()
            closed = json.loads(self.rows["task"])
            self.assertEqual((closed["runId"], closed["resumeOwner"]), (run, active["resumeOwner"]))
            self.assertNotEqual(closed["revision"], active["revision"])
            self.assertEqual((closed["active"], closed["attempt"], closed["callsUsed"]), (0, "", phase))
            self.assertEqual(self.rows[CHAT_KEY], transcript)

            self.answer(reports[phase])
            saved, release = Event(), Event()
            self.db.pause_report = reports[phase], saved, release
            try:
                self.restart()
                self.assertTrue(saved.wait(8), f"Missing report {phase + 1}")
                self.kill()
            finally:
                release.set()
        self.restart()
        self.assert_finished(run, reports)
        self.assertEqual(self.rows[CHAT_KEY], transcript)

    def test_middle_report_is_reused_and_only_the_remaining_phases_run(self):
        run = self.crash_after_append(2)
        header, reply = [json.loads(row) for row in self.rows[CHAT_KEY].splitlines()[-2:]]
        self.assertEqual(header["taskAttempt"], reply["attempt"])
        self.assertEqual((header["taskRun"], header["phase"], header["phases"]), (run, 2, 4))
        self.assertEqual((reply["taskReport"], reply["base"]), (run, 1))
        third, _ = self.answer(DOCS)
        self.answer(FINAL)
        self.restart()
        self.assertTrue(third.wait(8))
        self.assert_finished(run)
        self.assertIn("Check docs", self.db.requests[2]["messages"][-1]["content"])
        self.assertIn(CODE, self.db.requests[3]["messages"][-1]["content"])

    def test_tool_trace_between_header_and_reply_does_not_repeat_the_read(self):
        (self.root / "workspace" / "notes.txt").write_text(fixture.FIRST)
        self.answer(tool("read", path="notes.txt"))
        self.answer(fixture.FIRST)
        saved, release = Event(), Event()
        self.db.pause_report = fixture.FIRST, saved, release
        try:
            run = self.api("taskStart", **fixture.CHAT, autoResume=1, callLimit=3)["runId"]
            self.assertTrue(saved.wait(8))
            self.kill()
        finally:
            release.set()
        transcript = self.rows[CHAT_KEY]
        self.assertEqual([json.loads(line)["role"] for line in transcript.splitlines()],
                         ["user", "action", "observation", "assistant"])
        last, _ = self.answer(fixture.FINAL)
        self.restart()
        self.assertTrue(last.wait(8))
        self.assert_finished(run, [fixture.FIRST, fixture.FINAL], calls=3)
        self.assertTrue(self.rows[CHAT_KEY].startswith(transcript))
        self.assertIn(fixture.FIRST, str(self.db.requests[-1]["messages"]))

    def test_final_report_closes_the_task_at_startup_without_an_extra_request(self):
        run = self.crash_after_append(4)
        transcript = self.rows[CHAT_KEY]
        self.restart()
        # Inspect the database before any status probe could repair the task.
        self.assertEqual(json.loads(self.rows["task"])["status"], "completed")
        self.assert_finished(run)
        self.assertEqual(self.rows[CHAT_KEY], transcript)
        self.api("taskResume", runId=run, completed=3, reject=True)
        self.assertEqual(len(self.db.requests), 4)

    def test_solo_synthesis_is_recoverable_even_with_parallelism_enabled(self):
        # Without an outline the planner gets sequential prerequisites.
        reports = [fixture.FIRST, CODE, DOCS, FINAL]
        run = self.crash_after_append(4, reports, parallelism=2)
        header, reply = [json.loads(row) for row in self.rows[CHAT_KEY].splitlines()[-2:]]
        self.assertEqual(header["taskAttempt"], reply["attempt"])
        self.restart()
        self.assertEqual(json.loads(self.rows["task"])["status"], "completed")
        self.assertEqual(self.assert_finished(run, reports)["parallelism"], 2)

    def test_recovered_research_still_requires_independent_review_of_the_draft(self):
        reports = [fixture.FIRST, fixture.FINAL]
        run = self.crash_after_append(1, reports, review=1, callLimit=3)
        self.answer(fixture.FINAL)
        checking, release = self.answer("PASS\nMatches the inventory.", hold=True)
        self.restart()
        try:
            self.assertTrue(checking.wait(8))
            task = self.api("taskStatus")
            self.assertEqual((task["completed"], task["reviewState"], task["callsUsed"]), (1, "checking", 3))
            self.assertNotIn("reviewDraft", task)
            self.assertEqual(self.replies(), [fixture.FIRST])
            self.assertIn(fixture.FIRST, str(self.db.requests[1]["messages"]))
            reviewer = str(self.db.requests[2]["messages"])
            for text in ("independent reviewer", fixture.FIRST, fixture.FINAL):
                self.assertIn(text, reviewer)
        finally:
            release.set()
        done = self.assert_finished(run, reports, calls=3)
        self.assertEqual(done["reviewState"], "approved")
        header = json.loads(self.rows[CHAT_KEY].splitlines()[-2])
        self.assertEqual(header["phase"], 2)
        self.assertNotIn("taskAttempt", header)

    def test_chat_receipt_cannot_approve_an_interrupted_private_review(self):
        self.answer(fixture.FIRST)
        self.answer(fixture.FINAL)
        checking, release = self.answer("PASS\nLost decision.", hold=True)
        run = self.api("taskStart", **fixture.CHAT, autoResume=1, review=1, callLimit=4)["runId"]
        try:
            self.assertTrue(checking.wait(8))
            self.kill()
        finally:
            release.set()
        record = json.loads(self.rows["task"])
        self.assertEqual((record["reviewState"], record["reviewDraft"]), ("checking", fixture.FINAL))
        # A reviewed answer must be committed with the approval, even when
        # chat contains an otherwise valid receipt for the active attempt.
        time, attempt = record["updated"], record["attempt"]
        forged = [
            dict(role="user", time=time, taskRun=run, phase=2, phases=2,
                 taskAttempt=attempt, content="Phase 2 of 2"),
            dict(role="assistant", time=time, taskReport=run, base=1,
                 attempt=attempt, content="Unapproved answer."),
        ]
        self.rows[CHAT_KEY] += "".join(json.dumps(row) + "\n" for row in forged)
        self.assert_idle_restart(status=None)
        paused = self.wait_for("interrupted")
        self.assertEqual((paused["reviewState"], paused["completed"], paused["callsUsed"]), ("checking", 1, 3))
        self.answer("PASS\nMatches the evidence.")
        self.api("taskResume", runId=run, completed=1, reviewKey=paused["reviewKey"])
        done = self.wait_for("completed")
        self.assertEqual((done["reviewState"], done["callsUsed"]), ("approved", 4))
        self.assertEqual(len(self.db.requests), 4)
        reviewer = str(self.db.requests[-1]["messages"])
        self.assertIn(fixture.FINAL, reviewer)
        self.assertNotIn("Unapproved answer.", reviewer)
        self.assertEqual(self.replies()[-1], fixture.FINAL)

    def test_late_codex_pairing_spends_only_the_remaining_slot(self):
        self.db.settings = dict(self.db.settings, codex="on")
        with self.bridge(fixture.FIRST) as first:
            run = self.crash_after_append(1, [fixture.FIRST, fixture.FINAL], codex=True)
            self.assertEqual(len(first), 1)
        self.restart()
        waiting = self.waiting_for_codex()
        self.assertEqual((waiting["runId"], waiting["completed"], waiting["callsUsed"]), (run, 1, 1))
        self.assertEqual((waiting["meteredCalls"], waiting["reportedTokens"]), (1, 17))
        self.assertEqual(self.replies(), [fixture.FIRST])
        with self.bridge(fixture.FINAL) as remaining:
            done = self.wait_for("completed")
            self.assertEqual(len(remaining), 1)
            self.assertIn(fixture.FIRST, str(remaining[0]["messages"]))
        self.assertEqual((done["runId"], done["completed"], done["callsUsed"]), (run, 2, 2))
        self.assertEqual((done["meteredCalls"], done["reportedTokens"]), (2, 34))
        self.assertFalse(done.get("waitingForCodex"))
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        self.assertEqual(self.db.requests, [])

    def test_polling_and_stale_controls_cannot_spend_or_replace_a_pending_recovery(self):
        run = self.crash_after_append(1)
        before = self.rows.copy()
        second, _ = self.answer(CODE)
        self.answer(DOCS)
        self.answer(FINAL)
        self.restart(gated=True)
        try:
            self.api("taskResume", runId=run, completed=0, reject=True)
            self.api("taskStart", **fixture.CHAT, runId=run, completed=0, reject=True)
            for task in (self.api("taskStatus"), self.api("state")["task"]):
                self.assert_public(task)
                self.assertEqual((task["runId"], task["status"], task["callsUsed"]), (run, "running", 1))
            self.assertEqual(self.rows, before)
            self.assertEqual(len(self.db.requests), 1)
        finally:
            self.db.scan_gate[1].set()
        self.assertTrue(second.wait(8))
        self.assert_finished(run)

    def test_stop_before_discovery_keeps_the_paid_report_for_manual_resume(self):
        run = self.crash_after_append(2)
        self.restart(gated=True)
        try:
            stopped = self.api("taskStop", runId=run)
            self.assertEqual((stopped["status"], stopped["completed"], stopped["callsUsed"]), ("stopped", 2, 2))
        finally:
            self.db.scan_gate[1].set()
        self.assertTrue(self.db.scanned.wait(8))
        self.api("taskResume", runId=run, completed=1, reject=True)
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(self.replies(), [PLAN, CODE])
        self.assertEqual(len(self.db.requests), 2)
        self.answer(DOCS)
        self.answer(FINAL)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished(run)

    def test_a_second_crash_after_reconciliation_reuses_the_saved_checkpoint(self):
        run = self.crash_after_append(2)
        saved, release = Event(), Event()
        self.db.pause_checkpoint = dict(completed=2), saved, release
        try:
            self.launch("me")
            self.assertTrue(saved.wait(8), "Recovery did not persist the report before continuing")
            self.kill()
        finally:
            release.set()
        record = json.loads(self.rows["task"])
        self.assertEqual((record["active"], record["attempt"], record["evidence"]), (0, "", [ROOT, CODE]))
        self.assertEqual(len(self.db.requests), 2)
        third, _ = self.answer(DOCS)
        self.answer(FINAL)
        self.restart()
        self.assertTrue(third.wait(8))
        self.assert_finished(run)

    def assert_manual_continuation(self, run):
        self.assert_idle_restart(status=None)
        paused = self.wait_for("interrupted")
        self.assertEqual((paused["runId"], paused["completed"], paused["callsUsed"]), (run, 2, 2))
        self.assertEqual(self.replies(), [PLAN, CODE])
        self.answer(DOCS)
        self.answer(FINAL)
        self.api("taskResume", runId=run, completed=2)
        self.assert_finished(run)

    def test_without_consent_headers_omit_attempts_and_only_manual_resume_continues(self):
        run = self.crash_after_append(2, automatic=False)
        for line in self.rows[CHAT_KEY].splitlines():
            self.assertNotIn("taskAttempt", json.loads(line))
        self.assert_manual_continuation(run)

    def test_legacy_header_allows_inspection_and_manual_resume_only(self):
        run = self.crash_after_append(2)
        rows = [json.loads(line) for line in self.rows[CHAT_KEY].splitlines()]
        self.assertEqual(rows[-2].pop("taskAttempt"), rows[-1]["attempt"])
        self.rows[CHAT_KEY] = "".join(json.dumps(row) + "\n" for row in rows)
        self.assert_manual_continuation(run)

    def test_inflight_planner_requires_explicit_retry_and_spends_the_lost_attempt(self):
        started, release = self.answer("Uncommitted findings.", hold=True)
        run = self.api("taskStart", **fixture.CHAT, autoResume=1, callLimit=3)["runId"]
        try:
            self.assertTrue(started.wait(8))
            self.kill()
        finally:
            release.set()
        original = json.loads(self.rows[CHAT_KEY].strip())
        self.assertEqual(original["taskAttempt"], json.loads(self.rows["task"])["attempt"])
        self.assert_idle_restart(status=None)
        paused = self.wait_for("interrupted")
        self.assertEqual((paused["completed"], paused["callsUsed"]), (0, 1))
        self.assertEqual(self.replies(), [])
        # If the explicit retry commits, the older orphan header for the
        # same phase cannot invalidate its new, distinct attempt.
        self.answer(fixture.FIRST)
        saved, release = Event(), Event()
        self.db.pause_report = fixture.FIRST, saved, release
        try:
            self.api("taskResume", runId=run, completed=0)
            self.assertTrue(saved.wait(8))
            self.kill()
        finally:
            release.set()
        last, _ = self.answer(fixture.FINAL)
        self.restart()
        self.assertTrue(last.wait(8))
        done = self.wait_for("completed")
        self.assertEqual((done["completed"], done["callsUsed"]), (2, 3))
        self.assertEqual(len(self.db.requests), 3)
        self.assertEqual(self.replies(), [fixture.FIRST, fixture.FINAL])
        rows = [json.loads(line) for line in self.rows[CHAT_KEY].splitlines()]
        self.assertNotEqual(original["taskAttempt"], rows[1]["taskAttempt"])
        self.assertEqual(rows[1]["taskAttempt"], rows[2]["attempt"])

    def test_only_one_ordered_bound_receipt_can_authorize_automatic_work(self):
        self.crash_after_append(2)
        saved = self.rows.copy()
        *prefix, header, reply = [json.loads(line) for line in saved[CHAT_KEY].splitlines()]
        attempt = json.loads(saved["task"])["attempt"]
        self.assertEqual((header["taskAttempt"], reply["attempt"]), (attempt, attempt))
        other = "a" * 32 if attempt != "a" * 32 else "b" * 32
        no_header_time = {k: v for k, v in header.items() if k != "time"}
        no_reply_time = {k: v for k, v in reply.items() if k != "time"}
        for label, *tail in (
            ("missing header text", {k: v for k, v in header.items() if k != "content"}, reply),
            ("contradictory header", dict(header, content="Phase 3 of 4"), reply),
            ("intervening turn", header, dict(role="user", content="Other request"), reply),
            ("missing header", reply),
            ("missing reply", header),
            ("duplicate header", header, header, reply),
            ("duplicate reply", header, reply, reply),
            ("reply before header", reply, header),
            ("header role", dict(header, role="action"), reply),
            ("header attempt", dict(header, taskAttempt=other), reply),
            ("header run", dict(header, taskRun="unrelated"), reply),
            ("header phase", dict(header, phase=3), reply),
            ("header phase count", dict(header, phases=5), reply),
            ("reply role", header, dict(reply, role="observation")),
            ("reply attempt", header, dict(reply, attempt=other)),
            ("both attempts stale", dict(header, taskAttempt=other), dict(reply, attempt=other)),
            ("reply run", header, dict(reply, taskReport="unrelated")),
            ("reply base", header, dict(reply, base=0)),
            ("tool decision", header, dict(reply, decision="pending")),
            ("job", header, dict(reply, job="queued")),
            ("blank report", header, dict(reply, content="  ")),
            ("missing header time", no_header_time, reply),
            ("missing reply time", header, no_reply_time),
            ("zero header time", dict(header, time=0), reply),
            ("nonnumeric reply time", header, dict(reply, time=str(reply["time"]))),
            ("reply predates header", header, dict(reply, time=header["time"] - 1)),
            ("future reply", header, dict(reply, time=reply["time"] + 86_400_000)),
        ):
            with self.subTest(case=label):
                self.rows.update(saved)
                self.rows[CHAT_KEY] = "".join(json.dumps(row) + "\n" for row in (*prefix, *tail))
                try:
                    # Public inspection has different legacy recovery rules.
                    self.assert_idle_restart(status=None)
                finally:
                    self.kill()

    def test_planner_cannot_adopt_another_goal_or_an_uncharged_reply(self):
        self.crash_after_append(1)
        saved = self.rows.copy()
        active = json.loads(saved["task"])
        header, reply = [json.loads(line) for line in saved[CHAT_KEY].splitlines()]
        for label, record, first in (
            ("different goal", active, dict(header, content="Look elsewhere.")),
            ("missing reservation", dict(active, callsUsed=0, meteredCalls=0, reportedTokens=0,
                                         phaseUsage=[dict(callsUsed=0, meteredCalls=0, reportedTokens=0)] * 4), header),
        ):
            with self.subTest(case=label):
                self.rows["task"] = json.dumps(record)
                self.rows[CHAT_KEY] = json.dumps(first) + "\n" + json.dumps(reply) + "\n"
                try:
                    self.assert_idle_restart(status=None)
                finally:
                    self.kill()


class PairExclusion(fixture.RestartFixture):
    script = pair.TaskPairRecovery.script
    progress = pair.TaskPairRecovery.progress
    assert_usage = pair.TaskPairRecovery.assert_usage
    assert_reports = pair.TaskPairRecovery.assert_reports

    def check_counterpart(self, staged):
        self.db.RequestHandlerClass = pair.PairPeer
        self.db.scripts = {}
        pair.TaskPairRecovery.crash_during_pair(self, staged=staged, automatic=True)
        rows = [json.loads(line) for line in self.rows[CHAT_KEY].splitlines()]
        planner, first, header, report = rows
        # A two-worker limit still permits ordinary solo research.
        self.assertEqual(planner["taskAttempt"], first["attempt"])
        self.assertEqual(header["phase"], 2)
        self.assertNotIn("taskAttempt", header)
        if staged:
            # A legacy sibling cannot authorize the normal pair recovery.
            saved = json.loads(self.rows["task"])
            del saved["held"]["attempt"]
            self.rows["task"] = json.dumps(saved)
        # Even a plausible serial receipt must not override a counterpart.
        header["taskAttempt"] = report["attempt"]
        self.rows[CHAT_KEY] = "".join(json.dumps(row) + "\n" for row in rows)
        self.assert_idle_restart(status=None)

    def test_pending_partner_cannot_be_treated_as_a_single_worker(self):
        self.check_counterpart(staged=False)

    def test_staged_partner_cannot_be_treated_as_a_single_worker(self):
        self.check_counterpart(staged=True)


if __name__ == "__main__":
    unittest.main()

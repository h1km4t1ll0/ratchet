"""Verify private draft review and single-publication recovery through the HTTP engine."""

import json
import os
import time
import unittest
from threading import Event

from background_tasks import CHAT, GOAL, OTHER, SETTINGS, EngineFixture, Peer, tool


FINDING = "The inventory lists seven open cases."
DRAFT = "Provisional total of six cases."
FIXED = 'Corrected count.\nThe inventory lists "seven" open cases ✓'
NOTE = "Use the inventory count."
REVISE = "REVISE\n" + NOTE
REASON = "The finding supports the count."
PASS = "PASS\n" + REASON
UNRELATED = "Unrelated conversation about bicycles."


class ReviewPeer(Peer):
    def model_reply(self, request):
        # Independent phases can arrive in either order. The other turns
        # have a fixed order and use the standard fixture queue.
        for phase in (2, 3):
            if phase in self.server.pair and f"phase {phase} of 4." in request["messages"][-1]["content"]:
                return self.server.pair.pop(phase)
        return super().model_reply(request)

    def respond(self, obj, code=200, pause=None):
        if self.path == "/model" and code == 200:
            obj["usage"] = dict(total_tokens=17)
        super().respond(obj, code, pause)

    def task_finish(self, rows, data):
        before = rows["task"]
        barrier = self.server.barrier
        if barrier and barrier[0] == "before":
            # The request never reaches storage. Restart from approval.
            self.server.barrier = None
            barrier[1].set()
            if not barrier[2].wait(12):
                self.server.unexpected.append("finish request timed out")
            return "stale"
        result = super().task_finish(rows, data)
        if result == "saved":
            self.server.captures.append((before, data["k"], data["v"]))
            if barrier:
                # The transaction committed but its acknowledgement was lost.
                self.server.barrier = None
                barrier[1].set()
                if not barrier[2].wait(12):
                    self.server.unexpected.append("finish acknowledgement timed out")
        return result


class ReviewFixture(EngineFixture):
    def setUp(self):
        super().setUp()
        self.db.settings = dict(SETTINGS, steps="4")
        self.db.pair = {}
        self.db.barrier = None
        self.db.captures = []
        self.db.RequestHandlerClass = ReviewPeer

    def start(self, limit, **fields):
        task = self.api("taskStart", **dict(CHAT, **fields), review=1, callLimit=limit)
        self.assert_review(task, "requested", 0)
        return task

    def assert_review(self, task, state, repairs):
        self.assertRegex(task["reviewKey"], r"^[0-9a-f]{32}$")
        self.assertEqual((task["reviewState"], task["repairs"]), (state, repairs))
        self.assertNotIn("reviewDraft", task)
        self.assertNotIn("evidence", task)

    def assert_usage(self, task, calls, metered=None):
        if metered is None:
            metered = calls
        self.assertEqual((task["callsUsed"], task["meteredCalls"], task["reportedTokens"]),
                         (calls, metered, 17 * metered))

    def assert_private(self, task, draft):
        self.assertEqual(task["completed"], task["phases"] - 1)
        stored = json.loads(self.db.records["test"]["task"])
        self.assertEqual(stored["reviewDraft"], draft)
        self.assertEqual(stored["reviewState"], task["reviewState"])
        self.assertEqual(self.api("state")["task"], task)
        rows = self.api("messages", id="notes")
        for text in (str(task), str(rows)):
            self.assertNotIn(draft.splitlines()[0][:24], text)
            self.assertNotIn("reviewDraft", text)
        self.assertFalse(any(row.get("phase") == task["phases"] for row in rows))
        self.assertEqual(self.db.captures, [])

    def assert_isolated(self, request, instruction, *required):
        self.assertNotIn("tools", request)
        system, user = request["messages"]
        self.assertEqual((system["role"], user["role"]), ("system", "user"))
        if instruction:
            self.assertIn(instruction, system["content"].lower())
        self.assertNotIn(UNRELATED, str(request))
        for value in (GOAL, FINDING, *required):
            quoted = json.dumps(value, ensure_ascii=False)
            self.assertTrue(value in user["content"] or quoted in user["content"],
                            f"Missing or incomplete input: {value[:48]}")

    def assert_approved(self, task, answer, repairs=0, reason=REASON):
        self.assert_review(task, "approved", repairs)
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["completed"], task["phases"])
        self.assertEqual(task["reviewNote"], reason)
        self.assertEqual(len(self.db.captures), 1)
        self.assertNotIn("reviewDraft", json.loads(self.db.records["test"]["task"]))
        rows = self.api("messages", id="notes")
        header, reply = rows[-2:]
        self.assertEqual((header["taskRun"], header["phase"]), (task["runId"], task["phases"]))
        self.assertEqual((reply["taskReport"], reply["base"]), (task["runId"], task["phases"] - 1))
        self.assertEqual(reply["content"], answer)
        self.assertEqual([row["content"] for row in rows].count(answer), 1)
        self.assertNotIn(reason, json.dumps(rows, ensure_ascii=False))

    def resume(self, task, **options):
        return self.api("taskResume", runId=task["runId"], completed=task["completed"],
                        reviewKey=task["reviewKey"], **options)

    def kill(self):
        self.process.kill()
        self.process.wait(timeout=5)


class TaskReview(ReviewFixture):
    def test_explicit_review_must_fit_the_existing_limit(self):
        for review, limit in ((1, 2), (1, 9), (2, 4), ("1", 4)):
            self.api("taskStart", **CHAT, review=review, callLimit=limit, reject=True)
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.db.requests, [])
        self.answer(FINDING)
        self.answer(DRAFT)
        self.api("taskStart", **CHAT, callLimit=2)
        done = self.wait_for("completed")
        self.assertNotIn("reviewState", done)
        self.assertNotIn("reviewKey", done)
        self.assert_usage(done, 2)
        self.assertEqual(self.replies(), [FINDING, DRAFT])
        self.assertEqual(self.db.captures, [])

    def test_minimum_budget_checks_the_entire_private_draft_without_history(self):
        self.answer(UNRELATED)
        self.api("chat", id="notes", input="What did we discuss?")
        draft = "Private summary. " + "x" * 34000 + " Final evidence ✓"
        reason = "雪" * 170 + "OK"  # Exactly 512 UTF-8 bytes.
        self.answer(FINDING)
        self.answer(draft)
        checking, release = self.answer("PASS\n" + reason, hold=True)
        self.start(3)
        try:
            self.assertTrue(checking.wait(8))
            task = self.api("taskStatus")
            self.assert_review(task, "checking", 0)
            self.assert_usage(task, 3, 2)
            self.assert_private(task, draft)
            self.assertIsNone(self.api("taskStatus", OTHER))
            self.assertEqual(self.replies(OTHER), [])
            _, initial, synthesis, reviewer = self.db.requests
            self.assertIn(UNRELATED, str(initial["messages"]))
            self.assertNotIn("tools", initial)
            self.assert_isolated(synthesis, None, "Read-only task · phase 2 of 2.")
            self.assert_isolated(reviewer, "independent reviewer", draft)
        finally:
            release.set()
        done = self.wait_for("completed")
        self.assert_approved(done, draft, reason=reason)
        self.assert_usage(done, 3)
        self.assertEqual(self.replies(), [UNRELATED, FINDING, draft])

    def test_repair_recheck_and_lost_finish_ack_publish_only_the_corrected_answer(self):
        self.answer(FINDING)
        self.answer(DRAFT)
        self.answer(REVISE)
        correcting, fix = self.answer(FIXED, hold=True)
        checking, approve = self.answer(PASS, hold=True)
        committed, release = Event(), Event()
        self.db.barrier = "after", committed, release
        self.start(5)
        try:
            self.assertTrue(correcting.wait(8))
            task = self.api("taskStatus")
            self.assert_review(task, "repairing", 0)
            self.assertEqual(task["reviewNote"], NOTE)
            self.assert_private(task, DRAFT)
            self.assert_isolated(self.db.requests[1], None, "Read-only task · phase 2 of 2.")
            self.assert_isolated(self.db.requests[2], "independent reviewer", DRAFT)
            self.assert_isolated(self.db.requests[-1], "correct the draft", DRAFT, NOTE)
            fix.set()
            self.assertTrue(checking.wait(8))
            checking_task = self.api("taskStatus")
            self.assert_review(checking_task, "checking", 1)
            self.assert_private(checking_task, FIXED)
            self.assert_isolated(self.db.requests[-1], "independent reviewer", FIXED)
            self.assertNotIn(DRAFT, str(self.db.requests[-1]))
            approve.set()
            self.assertTrue(committed.wait(6), "missing atomic finish after approval")
            self.kill()
        finally:
            fix.set()
            approve.set()
            release.set()
        self.launch()
        done = self.api("taskStatus")
        self.assert_approved(done, FIXED, repairs=1)
        self.assert_usage(done, 5)
        self.assertEqual(self.replies(), [FINDING, FIXED])
        self.assertNotIn(DRAFT, str(self.api("messages", id="notes")))
        self.resume(done, reject=True)
        self.assertEqual(len(self.db.requests), 5)
        if os.environ.get("RATCHET_TEST_CAPTURE") == "1":
            prior, revision, batch = self.db.captures[0]
            print(prior.encode().hex(), revision, batch.encode().hex(), sep="\t")

    def restart_before_publication(self):
        for reply in (FINDING, DRAFT, PASS):
            self.answer(reply)
        pending, release = Event(), Event()
        self.db.barrier = "before", pending, release
        self.start(3)
        try:
            self.assertTrue(pending.wait(8), "missing final publication")
            self.kill()
        finally:
            release.set()
        self.launch()
        paused = self.wait_for("interrupted")
        self.assert_review(paused, "approved", 0)
        self.assert_private(paused, DRAFT)
        self.assert_usage(paused, 3)
        return paused

    def test_approval_survives_restart_without_a_spare_model_call(self):
        paused = self.restart_before_publication()
        self.resume(paused)
        self.assert_approved(self.wait_for("completed"), DRAFT)
        self.assertEqual(len(self.db.requests), 3)

    def assert_legacy_notes(self, original, published):
        rows = self.db.records["test"]
        calls = original["callsUsed"]
        record, history = json.loads(rows["task"]), rows["sessions/notes"]
        for separator in ("\u2028", "\u2029"):
            with self.subTest(separator=ascii(separator)):
                # Only the stored note predates the stricter single-line rule.
                note = "Checked the count." + separator + "It matches."
                saved = json.dumps(dict(record, reviewNote=note), ensure_ascii=False)
                rows["task"] = saved
                task = self.api("taskStatus")
                self.assertEqual(task, dict(original, reviewNote=note))
                self.assertEqual(self.api("state")["task"], task)
                if published:
                    self.assert_approved(task, DRAFT, reason=note)
                else:
                    error = self.resume(task, reject=True)
                    self.assertEqual(error, "This review used a multiline reason. Start a new task.")
                    self.assert_private(task, DRAFT)
                self.assertEqual((rows["task"], rows["sessions/notes"]), (saved, history))
                self.assertEqual(len(self.db.requests), calls)
        prior = [FINDING, DRAFT] if published else [FINDING]
        self.assertEqual(self.replies(), prior)
        replacement = dict(CHAT)
        if not published:
            replacement.update(runId=original["runId"], completed=1)
            self.api("taskStart", reject=True, **replacement)
            replacement["reviewKey"] = original["reviewKey"]
        self.answer("New first report.")
        self.answer("New final answer.")
        self.api("taskStart", **replacement)
        self.wait_for("completed")
        self.assertEqual(self.replies(), prior + ["New first report.", "New final answer."])
        self.assertEqual(len(self.db.requests), calls + 2)

    def test_completed_legacy_approval_is_readable_and_replaceable(self):
        for reply in (FINDING, DRAFT, PASS):
            self.answer(reply)
        self.start(3)
        done = self.wait_for("completed")
        self.assert_released(time.monotonic())
        self.assert_legacy_notes(done, published=True)

    def test_unpublished_legacy_approval_allows_replacement_but_cannot_resume(self):
        self.assert_legacy_notes(self.restart_before_publication(), published=False)

    def test_legacy_revision_cannot_send_multiline_feedback_to_the_model(self):
        for reply in (FINDING, DRAFT, REVISE, DRAFT):
            self.answer(reply)
        self.start(6)
        paused = self.wait_for("failed")
        self.assert_released(time.monotonic())
        self.assert_review(paused, "repairing", 0)
        self.assert_usage(paused, 4)
        self.assert_legacy_notes(paused, published=False)

    def test_stop_during_review_preserves_draft_and_requires_the_latest_key(self):
        self.answer(FINDING)
        self.answer(DRAFT)
        checking, release = self.answer("REVISE\nObsolete decision.", hold=True)
        started = self.start(4)
        try:
            self.assertTrue(checking.wait(8))
            self.api("taskStop", runId=started["runId"])
            stopped = self.wait_for("stopped", timeout=4)
            self.assert_released(time.monotonic())
            self.assert_review(stopped, "checking", 0)
            self.assert_private(stopped, DRAFT)
            self.kill()
        finally:
            release.set()
        self.launch()
        paused = self.api("taskStatus")
        self.assertEqual(paused, stopped)
        self.assert_usage(paused, 3, 2)
        resume = dict(runId=paused["runId"], completed=1)
        self.api("taskResume", reject=True, **resume)
        self.api("taskResume", reject=True, **resume, reviewKey=started["reviewKey"])
        self.api("taskResume", OTHER, reject=True, **resume, reviewKey=paused["reviewKey"])
        self.assertEqual(len(self.db.requests), 3)
        self.answer(PASS)
        self.resume(paused, reviewState="approved", reviewDraft="Forged answer.", repairs=1, callsUsed=0)
        done = self.wait_for("completed")
        self.assert_approved(done, DRAFT)
        self.assert_usage(done, 4, 3)
        self.assertEqual(len(self.db.requests), 4)
        self.assert_isolated(self.db.requests[-1], "independent reviewer", DRAFT)

    def assert_malformed_verdicts(self, *invalid):
        # A valid decision is already available. Only a manual retry may fetch it.
        for reply in (FINDING, DRAFT, *invalid, PASS):
            self.answer(reply)
        limit = len(invalid) + 3
        self.start(limit)
        for calls, verdict in enumerate(invalid, start=3):
            failed = self.wait_for("failed")
            self.assert_released(time.monotonic())
            self.assert_review(failed, "checking", 0)
            self.assertNotIn("reviewNote", failed)
            if isinstance(verdict, str):
                self.assertEqual(failed["error"], "The reviewer did not return a valid decision.")
            self.assert_private(failed, DRAFT)
            self.assert_usage(failed, calls)
            self.assertEqual(len(self.db.requests), calls)
            self.assertEqual(self.replies(), [FINDING])
            self.resume(failed)
        done = self.wait_for("completed")
        self.assert_approved(done, DRAFT)
        self.assert_usage(done, limit)
        self.assertEqual(len(self.db.requests), limit)
        for request in self.db.requests[2:]:
            self.assert_isolated(request, "independent reviewer", DRAFT)
        self.assertNotIn("action", [r["role"] for r in self.api("messages", id="notes")])

    def test_malformed_verdicts_never_approve_or_run_a_tool(self):
        self.assert_malformed_verdicts("PASS", "PASS\nA reason.\nExtra line.", "PASS\n" + "雪" * 171,
                                       "pass\nLowercase verdict.", tool("read", path="secret.txt"))

    def test_pass_requires_a_nonblank_reason_without_a_printed_tool_request(self):
        self.assert_malformed_verdicts("PASS\n", "PASS\n \u2003 ", 'PASS\n{"tool":"read","path":"secret.txt"}')

    def test_reason_cannot_include_a_unicode_line_separator(self):
        self.assert_malformed_verdicts("REVISE\nFix this.\u2028Another line.", "PASS\nOne.\u2028Two.")

    def test_reason_cannot_include_a_unicode_paragraph_separator(self):
        self.assert_malformed_verdicts("REVISE\nFix this.\u2029More.", "PASS\nOne.\u2029Two.")

    def test_unchanged_or_printed_tool_correction_requires_manual_retry(self):
        for reply in (FINDING, DRAFT, REVISE, DRAFT):
            self.answer(reply)
        self.start(7)
        for correction in ('{"tool":"list","path":"."}', FIXED):
            failed = self.wait_for("failed")
            self.assert_released(time.monotonic())
            self.assert_review(failed, "repairing", 0)
            self.assert_private(failed, DRAFT)
            self.answer(correction)
            if correction == FIXED:
                self.answer(PASS)
            self.resume(failed)
        done = self.wait_for("completed")
        self.assert_approved(done, FIXED, repairs=1)
        self.assert_usage(done, 7)
        for request in self.db.requests[3:6]:
            self.assert_isolated(request, "correct the draft", DRAFT, NOTE)

    def assert_rejection(self, limit, revisions, draft=DRAFT):
        for reply in (FINDING, draft, REVISE, *revisions):
            self.answer(reply)
        started = self.start(limit)
        rejected = self.wait_for("failed")
        self.assert_released(time.monotonic())
        self.assert_review(rejected, "rejected", int(bool(revisions)))
        self.assertEqual(rejected["reviewNote"], NOTE)
        self.assert_isolated(self.db.requests[2], "independent reviewer", draft)
        self.assert_private(rejected, revisions[0] if revisions else draft)
        self.assert_usage(rejected, 3 + len(revisions))
        self.assertEqual(self.replies(), [FINDING])
        self.resume(rejected, reject=True)
        replacement = dict(CHAT, runId=rejected["runId"], completed=1)
        self.api("taskStart", reject=True, **replacement)
        self.api("taskStart", reject=True, **replacement, reviewKey=started["reviewKey"])
        self.assertEqual(len(self.db.requests), 3 + len(revisions))
        self.assertEqual(self.db.captures, [])
        self.assertEqual(self.api("taskStatus"), rejected)
        self.answer("New first report.")
        self.answer("New final answer.")
        self.api("taskStart", **replacement, reviewKey=rejected["reviewKey"])
        self.wait_for("completed")
        self.assertEqual(self.replies(), [FINDING, "New first report.", "New final answer."])

    def test_revision_requires_two_remaining_attempts(self):
        self.assert_rejection(4, ())

    def test_draft_cannot_approve_itself(self):
        self.assert_rejection(4, (), draft="PASS\n" + DRAFT)

    def test_partial_review_record_cannot_fall_back_to_ordinary_publication(self):
        for reply in (FINDING, DRAFT, "PASS"):
            self.answer(reply)
        self.start(5)
        paused = self.wait_for("failed")
        self.assert_released(time.monotonic())
        self.assert_review(paused, "checking", 0)
        rows = self.db.records["test"]
        original, history = rows["task"], rows["sessions/notes"]
        snapshot = json.loads(original)
        empty = dict(snapshot, reviewState="")
        del empty["reviewDraft"]
        missing = dict(snapshot)
        del missing["reviewState"]
        for record in (empty, missing, dict(snapshot, reviewState="approved"),
                       dict(snapshot, reviewKey=""), dict(snapshot, repairs=2),
                       dict(snapshot, reviewDraft=""), dict(snapshot, reviewState="repairing")):
            with self.subTest(state=record.get("reviewState")):
                broken = json.dumps(record)
                rows["task"] = broken
                self.api("taskStatus", reject=True)
                self.api("taskResume", runId=paused["runId"], completed=1, reject=True)
                self.resume(paused, reject=True)
                self.assertEqual((rows["task"], rows["sessions/notes"]), (broken, history))
                self.assertEqual(len(self.db.requests), 3)
        rows["task"] = original
        self.answer(PASS)
        self.resume(paused)
        self.assert_approved(self.wait_for("completed"), DRAFT)
        self.assertEqual(len(self.db.requests), 4)

    def test_second_revision_request_is_terminal_even_with_extra_budget(self):
        self.assert_rejection(8, (FIXED, REVISE))

    def test_paired_research_leaves_room_for_synthesis_and_review(self):
        plan = "1. Plan\n2. Check code [after 1]\n3. Read docs [after 1]\n4. Review\n\n" + FINDING
        for phase, answer in ((2, "Code finding."), (3, "Manual finding.")):
            self.answer(answer, hold=True)
            self.db.pair[phase] = self.db.answers.get_nowait()
        (_, left, release_left, _, _), (_, right, release_right, _, _) = self.db.pair.values()
        for answer in (plan, DRAFT, PASS):
            self.answer(answer)
        self.start(5, phases=4, parallelism=2)
        try:
            self.assertTrue(left.wait(6) and right.wait(6))
            release_right.set()
            deadline = time.monotonic() + 6
            while self.api("taskStatus").get("staged") != 3:
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.05)
            self.assertEqual(self.replies(), [plan])
        finally:
            release_left.set()
            release_right.set()
        done = self.wait_for("completed")
        self.assert_approved(done, DRAFT)
        self.assert_usage(done, 5)
        self.assertEqual(len(self.db.requests), 5)
        self.assertEqual(self.replies(), [plan, "Code finding.", "Manual finding.", DRAFT])
        for request in self.db.requests:
            self.assertNotIn("tools", request)
        findings = ("Code finding.", "Manual finding.")
        self.assert_isolated(self.db.requests[-2], None, "Read-only task · phase 4 of 4.", *findings)
        self.assert_isolated(self.db.requests[-1], "independent reviewer", DRAFT, *findings)


if __name__ == "__main__":
    unittest.main()

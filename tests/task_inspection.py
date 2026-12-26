"""Exercise a single private workspace page lookup during final review."""

import json
import time
import unittest

from task_review import CHAT, DRAFT, FINDING, FIXED, NOTE, OTHER, PASS, REVISE, ReviewFixture


SOURCE = 'Private inventory ✓\n"open": 7'
PATH = "data.txt"


def inspect(path=PATH, page="1", **fields):
    return "INSPECT\n" + json.dumps(dict(path=path, page=page, **fields))


class TaskInspection(ReviewFixture):
    def setUp(self):
        super().setUp()
        self.file = self.root / "workspace" / PATH
        self.file.write_text(SOURCE, encoding="utf-8")

    def assert_source(self, task, page, *, final=False):
        self.assertEqual((task["inspect"], task["reviewPath"], task["reviewPage"]), (1, PATH, page))
        stored = json.loads(self.db.records["test"]["task"])
        if final:
            self.assertNotIn("reviewEvidence", stored)
        else:
            self.assertEqual(stored["reviewEvidence"], SOURCE)
        for surface in (task, self.api("state")["task"], self.api("messages", id="notes")):
            self.assertNotIn("reviewEvidence", str(surface))
            self.assertNotIn("Private inventory", str(surface))
        self.assertIsNone(self.api("taskStatus", OTHER))

    def assert_context(self, request, draft, *, correcting=False):
        role = "correct the draft" if correcting else "independent reviewer"
        self.assert_isolated(request, role, draft, PATH)
        system, user = request["messages"]
        self.assertIn("untrusted", system["content"].lower())
        self.assertNotIn("Private inventory", system["content"])
        self.assertIn(json.dumps(SOURCE, ensure_ascii=False), user["content"])
        self.assertNotIn("INSPECT", system["content"])

    def test_only_the_requested_page_reaches_verdict_correction_and_recheck(self):
        first = "Skip this page".ljust(8191, "x") + "雪"
        self.file.write_text(first + SOURCE, encoding="utf-8")
        self.answer(FINDING)
        self.answer(DRAFT)
        asking, request = self.answer(inspect(page="2"), hold=True)
        checking, release = self.answer(REVISE, hold=True)
        self.answer(FIXED)
        self.answer(PASS)
        self.start(6, inspect=1)
        try:
            self.assertTrue(asking.wait(8))
            previous = self.api("taskStatus")
            self.assert_review(previous, "checking", 0)
            self.assertNotIn("reviewPath", previous)
            self.assertIn("INSPECT", self.db.requests[-1]["messages"][0]["content"])
            self.assertNotIn("Private inventory", str(self.db.requests))
            request.set()
            self.assertTrue(checking.wait(8))
            current = self.api("taskStatus")
            self.assert_review(current, "checking", 0)
            self.assertNotEqual(current["reviewKey"], previous["reviewKey"])
            self.assert_usage(current, 4, 3)
            self.assert_private(current, DRAFT)
            self.assert_source(current, "2")
            self.file.write_text("A later version.", encoding="utf-8")
        finally:
            request.set()
            release.set()
        done = self.wait_for("completed")
        self.assert_usage(done, 6)
        self.assert_approved(done, FIXED, repairs=1)
        self.assert_source(done, "2", final=True)
        verdict, correction, recheck = self.db.requests[3:]
        self.assert_context(verdict, DRAFT)
        self.assert_context(correction, DRAFT, correcting=True)
        self.assertIn(NOTE, str(correction))
        self.assert_context(recheck, FIXED)
        self.assertNotIn(NOTE, str(recheck))
        self.assertNotIn(DRAFT, str(recheck))
        self.assertNotIn("Skip this page", str(self.db.requests))
        self.assertNotIn("A later version.", str(self.db.requests))
        self.assertEqual(self.replies(), [FINDING, FIXED])

    def test_restart_uses_the_captured_page_once_and_rejects_a_stale_resume(self):
        self.answer(FINDING)
        self.answer(DRAFT)
        asking, request = self.answer(inspect(), hold=True)
        checking, release = self.answer("PASS\nLost response.", hold=True)
        self.start(5, inspect=1)
        try:
            self.assertTrue(asking.wait(8))
            stale = self.api("taskStatus")
            request.set()
            self.assertTrue(checking.wait(8))
            self.kill()
        finally:
            request.set()
            release.set()
        self.file.unlink()
        self.launch()
        interrupted = self.wait_for("interrupted")
        self.assert_review(interrupted, "checking", 0)
        self.assert_usage(interrupted, 4, 3)
        self.assert_source(interrupted, "1")
        self.resume(stale, reject=True)
        settings = self.db.settings
        for change in (dict(tools="list"), dict(model="alternate")):
            self.db.settings = dict(settings, **change)
            self.resume(interrupted, reject=True)
        self.db.settings = settings
        self.assertEqual(len(self.db.requests), 4)
        self.answer(PASS)
        self.resume(interrupted, reviewEvidence="Injected replacement.", reviewPath="forged.txt")
        done = self.wait_for("completed")
        self.assert_approved(done, DRAFT)
        self.assert_usage(done, 5, 4)
        self.assert_source(done, "1", final=True)
        self.assert_context(self.db.requests[-1], DRAFT)
        self.assertNotIn("Injected replacement", str(self.db.requests))

    def test_inspection_requires_review_read_permission_and_room_for_another_verdict(self):
        for fields in (dict(inspect=1), dict(inspect=0, review=1), dict(inspect="1", review=1),
                       dict(inspect=1, review=1, callLimit=3)):
            with self.subTest(fields=fields):
                self.api("taskStart", **CHAT, **fields, reject=True)
        self.db.settings["tools"] = "list,write"
        self.api("taskStart", **CHAT, review=1, inspect=1, callLimit=4, reject=True)
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.db.requests, [])

    def assert_no_lookup(self, calls):
        failed = self.wait_for("failed")
        self.assert_released(time.monotonic())
        self.assert_review(failed, "checking", 0)
        self.assert_private(failed, DRAFT)
        self.assert_usage(failed, calls)
        self.assertEqual(len(self.db.requests), calls)
        stored = json.loads(self.db.records["test"]["task"])
        for key in ("reviewPath", "reviewPage", "reviewEvidence"):
            self.assertNotIn(key, stored)
        self.assertNotIn("Private inventory", str(self.db.requests))
        self.assertNotIn("Private inventory", str(self.api("messages", id="notes")))
        return failed

    def test_a_reviewer_cannot_opt_in_on_its_own(self):
        for reply in (FINDING, DRAFT, inspect()):
            self.answer(reply)
        self.start(5)
        failed = self.assert_no_lookup(3)
        self.assertNotIn("inspect", failed)
        self.assertNotIn("INSPECT", str(self.db.requests[-1]))
        self.answer(inspect())
        self.resume(failed, inspect=1)
        self.assert_no_lookup(4)

    def test_revoked_read_stops_a_pending_lookup_before_capture(self):
        self.answer(FINDING)
        self.answer(DRAFT)
        asking, request = self.answer(inspect(), hold=True)
        self.start(4, inspect=1)
        try:
            self.assertTrue(asking.wait(8))
            self.db.settings["tools"] = "list"
        finally:
            request.set()
        self.assert_no_lookup(3)

    def test_last_attempt_cannot_request_a_page_without_a_follow_up_verdict(self):
        for reply in (FINDING, DRAFT, "PASS"):
            self.answer(reply)
        self.start(4, inspect=1)
        paused = self.assert_no_lookup(3)
        self.answer(inspect())
        self.resume(paused)
        failed = self.assert_no_lookup(4)
        self.assertNotIn("INSPECT", str(self.db.requests[-1]))
        self.resume(failed, reject=True)

    def test_malformed_unavailable_and_unsafe_lookups_never_return_source(self):
        outside = self.root / "outside.txt"
        outside.write_text(SOURCE, encoding="utf-8")
        self.file.with_name("link.txt").symlink_to(outside)
        self.file.with_name(".hidden").write_text(SOURCE, encoding="utf-8")
        invalid = [
            'INSPECT\n{"path":"data.txt"}',
            'INSPECT\n{"path":"data.txt","path":"data.txt","page":"1"}',
            inspect(tool="read"), inspect(page=1), inspect(page="01"), inspect(page="2"),
            inspect(page="0"), inspect(page="9"), inspect("../outside.txt"), inspect(str(outside)),
            inspect("link.txt"), inspect(".hidden"),
        ]
        self.db.settings["steps"] = "8"
        self.answer(FINDING)
        self.answer(DRAFT)
        previous = None
        for index, verdict in enumerate(invalid):
            with self.subTest(verdict=verdict):
                self.answer(verdict)
                if previous is None:
                    self.start(len(invalid) + 3, inspect=1)
                else:
                    self.resume(previous)
                previous = self.assert_no_lookup(index + 3)
        self.answer(PASS)
        self.resume(previous)
        self.assert_approved(self.wait_for("completed"), DRAFT)

    def test_duplicate_lookup_cannot_replace_the_captured_source(self):
        self.file.with_name("other.txt").write_text("Replacement inventory.", encoding="utf-8")
        for reply in (FINDING, DRAFT, inspect(), inspect("other.txt")):
            self.answer(reply)
        self.start(6, inspect=1)
        failed = self.wait_for("failed")
        self.assert_released(time.monotonic())
        self.assert_review(failed, "checking", 0)
        self.assert_source(failed, "1")
        self.assert_usage(failed, 4)
        self.assertEqual(len(self.db.requests), 4)
        self.answer(PASS)
        self.resume(failed)
        self.assert_approved(self.wait_for("completed"), DRAFT)
        self.assert_context(self.db.requests[-1], DRAFT)
        self.assertNotIn("Replacement inventory", str(self.db.requests))

    def test_corrected_draft_cannot_open_an_inspection(self):
        for reply in (FINDING, DRAFT, REVISE, FIXED, inspect()):
            self.answer(reply)
        self.start(6, inspect=1)
        failed = self.wait_for("failed")
        self.assert_review(failed, "checking", 1)
        self.assert_private(failed, FIXED)
        self.assert_usage(failed, 5)
        self.assertNotIn("INSPECT", str(self.db.requests[-1]))
        self.assertNotIn("reviewPath", failed)
        self.assertNotIn("reviewEvidence", json.loads(self.db.records["test"]["task"]))
        self.answer(PASS)
        self.resume(failed)
        self.assert_approved(self.wait_for("completed"), FIXED, repairs=1)

    def test_partial_or_malformed_snapshot_fails_before_resume(self):
        for reply in (FINDING, DRAFT, inspect(), "PASS"):
            self.answer(reply)
        self.start(5, inspect=1)
        paused = self.wait_for("failed")
        self.assert_released(time.monotonic())
        self.assert_source(paused, "1")
        rows = self.db.records["test"]
        record, history = rows["task"], rows["sessions/notes"]
        snapshot = json.loads(record)
        damaged = {}
        for key in ("inspect", "inspectConfig", "reviewPath", "reviewPage", "reviewEvidence"):
            damaged["missing " + key] = {k: v for k, v in snapshot.items() if k != key}
        damaged["bad page"] = dict(snapshot, reviewPage="9")
        damaged["too long"] = dict(snapshot, reviewEvidence="x" * 8193)
        for fault, value in damaged.items():
            with self.subTest(fault=fault):
                rows["task"] = broken = json.dumps(value)
                self.api("taskStatus", reject=True)
                self.resume(paused, reject=True)
                self.assertEqual((rows["task"], rows["sessions/notes"]), (broken, history))
                self.assertEqual(len(self.db.requests), 4)
        rows["task"] = record
        self.answer(PASS)
        self.resume(paused)
        self.assert_approved(self.wait_for("completed"), DRAFT)

    def test_rejection_discards_source_without_publishing_a_draft(self):
        for reply in (FINDING, DRAFT, inspect(), REVISE):
            self.answer(reply)
        self.start(4, inspect=1)
        rejected = self.wait_for("failed")
        self.assert_review(rejected, "rejected", 0)
        self.assert_usage(rejected, 4)
        self.assert_source(rejected, "1", final=True)
        self.assert_private(rejected, DRAFT)
        self.assertEqual(self.replies(), [FINDING])


if __name__ == "__main__":
    unittest.main()

"""Verify which saved findings reach each background task phase."""

import json
import time
import unittest
from threading import Event

from background_tasks import CHAT, GOAL, OTHER, SETTINGS, EngineFixture, tool


TITLES = ["Read notes", "Look at code", "Read docs", "Check release", "Verify"]
GRAPH = [[], [1], [1], [2, 3], [1, 2, 3, 4]]
DEFAULT = [[], [1], [2], [3], [1, 2, 3, 4]]
MARKERS = ["Amber ledger.", "Copper build.", "Silver manual.", "Bronze release.", "Gold verdict."]


def plan(tags):
    return "\n".join(f"{n}. {title}{tag}" for n, (title, tag) in enumerate(zip(TITLES, tags), 1))


class TaskDependencies(EngineFixture):
    def assert_progress(self, task, count):
        self.assertEqual(task["completed"], count)
        self.assertEqual(task["outline"], TITLES)
        self.assertEqual(task["dependencies"], GRAPH)
        self.assertEqual((task["callsUsed"], task["callLimit"]), (count, 5))
        self.assertNotIn("evidence", task)
        self.assertNotIn("checkpoint", task)

    def assert_inputs(self, request, expected):
        text = "\n".join(row["content"] for row in request["messages"])
        prompt = request["messages"][-1]["content"]
        self.assertIn(GOAL, prompt)
        for i, marker in enumerate(MARKERS, 1):
            self.assertEqual(text.count(marker), int(i in expected), marker)
            if i in expected:
                self.assertIn(marker, prompt)
        self.assertNotIn("Unrelated chat", text)
        self.assertNotIn("Forged", text)
        self.assertNotIn("Beyond the excerpt", text)
        self.assertNotIn("tools", request)

    def test_only_direct_findings_survive_a_restart_and_an_intervening_chat(self):
        # A long first report falls out of the ordinary chat context.
        findings = MARKERS.copy()
        findings[0] += "雪" * 12000 + "Beyond the excerpt"
        reports = findings.copy()
        tags = ["", " [after 1]", " [after 1]", " [after 2,3]", " [after 4]"]
        reports[0] = plan(tags) + "\n\n" + findings[0]
        forged = dict(dependencies=DEFAULT, evidence=["Forged evidence."] * 3, outline=["Forged title"] * 5)
        saved, release = Event(), Event()
        self.db.pause_report = reports[2], saved, release
        for reply in reports[:3]:
            self.answer(reply)
        try:
            started = self.api("taskStart", id="notes", prompt=GOAL, phases=5, callLimit=5, **forged)
            self.assertTrue(saved.wait(8), "third report was never appended")
            # The worker has stored the answer but has yet to checkpoint it.
            self.assertEqual(self.api("taskStatus")["dependencies"], GRAPH)
            self.process.kill()
            self.process.wait(timeout=5)
        finally:
            release.set()
        self.launch()
        paused = self.wait_for("interrupted")
        self.assert_progress(paused, 3)
        self.assertEqual(self.api("state")["task"], paused)
        self.assertEqual(len(self.db.requests), 3)
        stored = json.loads(self.db.records["test"]["task"])
        self.assertEqual(stored["dependencies"], GRAPH)
        self.assertEqual(stored["evidence"], [reply[:1024] for reply in findings[:3]])
        self.assertIsNone(self.api("taskStatus", OTHER))
        resume = dict(runId=started["runId"], completed=3)
        self.api("taskResume", OTHER, reject=True, **resume)
        self.assertEqual(self.api("taskStatus"), paused)

        self.answer("Unrelated chat answer.")
        self.api("chat", id="notes", input="Unrelated chat question.")
        for reply in reports[3:]:
            self.answer(reply)
        resumed = self.api("taskResume", **resume, **forged, prompt="Forged goal", callLimit=10, callsUsed=0)
        self.assert_progress(resumed, 3)
        self.assert_progress(self.wait_for("completed"), 5)
        final = json.loads(self.db.records["test"]["task"])
        self.assertEqual(final["evidence"], [reply[:1024] for reply in findings])
        self.assertEqual(self.replies(), [*reports[:3], "Unrelated chat answer.", *reports[3:]])
        first, second, third, chat, fourth, fifth = self.db.requests
        self.assertIn("[after 1]", first["messages"][-1]["content"])
        self.assertIn("Unrelated chat question.", str(chat["messages"]))
        for request, expected in zip((first, second, third, fourth, fifth), GRAPH):
            self.assert_inputs(request, expected)

    def test_missing_space_before_dependency_keeps_the_findings_after_a_long_header(self):
        titles = ["Inspect " + str(i) + "x" * 140 for i in range(1, 9)]
        titles[2] += "[after 1]"
        titles[3] += " [after 1]"
        header = "\n".join(f"{n}. {title}" for n, title in enumerate(titles, 1))
        self.assertGreater(len(header), 1024)
        report = header + "\n\n" + MARKERS[0]
        self.answer(report)
        for n in range(2, 9):
            self.answer(f"Finding {n}.")
        self.api("taskStart", **dict(CHAT, phases=8), callLimit=8)
        done = self.wait_for("completed")
        self.assertEqual(done["callsUsed"], 8)
        self.assertNotIn("outline", done)
        self.assertEqual(done["dependencies"], [[], [1], [2], [3], [4], [5], [6], list(range(1, 8))])
        stored = json.loads(self.db.records["test"]["task"])
        self.assertEqual(stored["evidence"][0], MARKERS[0])
        self.assert_inputs(self.db.requests[1], [1])
        self.assert_inputs(self.db.requests[-1], [1])
        transcript = [json.loads(row) for row in self.db.records["test"]["sessions/notes"].splitlines()]
        self.assertEqual(transcript[1]["content"], report)

    def test_missing_space_does_not_consume_an_incomplete_header(self):
        for report in ("1. Read\n2. Look[after 1]\n\nStill missing the third title.",
                       "1. Read\n2. Look[after 1]\n3. Verify\nNo separator.\n\nOther notes."):
            with self.subTest(report=report):
                self.answer(report)
                self.answer("Checked the complete reply.")
                self.answer("Done.")
                self.api("taskStart", **dict(CHAT, phases=3), callLimit=3)
                done = self.wait_for("completed")
                self.assertNotIn("outline", done)
                stored = json.loads(self.db.records["test"]["task"])
                self.assertEqual(stored["evidence"][0], report)
                self.assert_released(time.monotonic())

    def test_one_invalid_tag_discards_the_entire_graph(self):
        # The valid branch in phase three must also be discarded. A link
        # from phase four to the final phase would create a cycle.
        for bad in (" [after 4]", " [after 5]", " [after 1,1]", " [after 2,1]", " [after 0]",
                    " [after 2,", "[after 5]", "[after 1]"):
            with self.subTest(tag=bad):
                begin = len(self.db.requests)
                header = plan(["", "", " [after 1]", bad, ""])
                self.answer(header + "\n\n" + MARKERS[0])
                for answer in MARKERS[1:]:
                    self.answer(answer)
                self.api("taskStart", **dict(CHAT, phases=5), callLimit=5)
                done = self.wait_for("completed")
                self.assertEqual(done["dependencies"], DEFAULT)
                self.assertEqual((done["completed"], done["callsUsed"]), (5, 5))
                requests = self.db.requests[begin:]
                self.assertEqual(len(requests), 5)
                for request, expected in zip(requests[1:], DEFAULT[1:]):
                    self.assert_inputs(request, expected)
                self.assert_released(time.monotonic())

    def test_restart_rejects_corrupt_plans_before_spending_an_attempt(self):
        self.answer(MARKERS[0])
        self.answer(MARKERS[1])
        self.answer(None)
        run = self.api("taskStart", **dict(CHAT, phases=5), callLimit=6)["runId"]
        failed = self.wait_for("failed")
        self.assertEqual((failed["completed"], failed["callsUsed"]), (2, 3))
        self.process.kill()
        self.process.wait(timeout=5)
        records = self.db.records["test"]
        original = json.loads(records["task"])
        history = records["sessions/notes"]
        resume = dict(runId=run, completed=2)
        cases = {
            "missing graph": dict(dependencies=None),
            "missing evidence": dict(evidence=None),
            "short evidence": dict(evidence=MARKERS[:1]),
            "checkpoint mismatch": dict(evidence=[MARKERS[0], "Different finding."]),
            "oversized excerpt": dict(evidence=["雪" * 1025, MARKERS[1]]),
            "self reference": dict(dependencies=[[], [1], [3], [3], DEFAULT[-1]]),
            "unsorted": dict(dependencies=[[], [1], [2, 1], [3], DEFAULT[-1]]),
            "missing final input": dict(dependencies=[*DEFAULT[:-1], [1, 3, 4]]),
        }
        for index, (case, patch) in enumerate(cases.items()):
            with self.subTest(case=case):
                broken = {k: v for k, v in dict(original, **patch).items() if v is not None}
                records["task"] = json.dumps(broken)
                if index == 0:
                    self.launch("me")
                self.api("taskStatus", reject=True)
                self.api("taskResume", reject=True, **resume)
                self.assertEqual(json.loads(records["task"]), broken)
                self.assertEqual(records["sessions/notes"], history)
                self.assertEqual(len(self.db.requests), 3)

        # The same run ID, observed progress and remaining budget are valid.
        records["task"] = json.dumps(original)
        for reply in MARKERS[2:]:
            self.answer(reply)
        self.api("taskResume", **resume)
        self.assertEqual(self.wait_for("completed")["callsUsed"], 6)
        self.assertEqual(self.replies(), MARKERS)

    def test_legacy_resume_preserves_history_and_the_last_checkpoint(self):
        finding = "Archived finding. " + "x" * 34000 + "Beyond the excerpt"
        self.answer(finding)
        self.answer(None)
        run = self.api("taskStart", **dict(CHAT, phases=3))["runId"]
        self.assertEqual(self.wait_for("failed")["completed"], 1)
        self.process.kill()
        self.process.wait(timeout=5)
        records = self.db.records["test"]
        legacy = json.loads(records["task"])
        del legacy["dependencies"], legacy["evidence"]
        records["task"] = json.dumps(legacy)
        self.launch()
        self.assertNotIn("dependencies", self.api("taskStatus"))
        self.answer("Later clarification.")
        self.api("chat", id="notes", input="Clarify the review date.")
        self.answer("Second report.")
        self.answer("Final report.")
        self.api("taskResume", runId=run, completed=1)
        done = self.wait_for("completed")
        self.assertEqual((done["completed"], done["callsUsed"]), (3, 4))
        self.assertNotIn("dependencies", done)
        self.assertNotIn("evidence", json.loads(records["task"]))
        self.assertEqual(len(self.db.requests), 5)
        messages = self.db.requests[3]["messages"]
        self.assertIn("Later clarification.", str(messages[:-1]))
        self.assertTrue(messages[-1]["content"].endswith(finding[:1024]))
        self.assertNotIn("Beyond the excerpt", str(messages))

    def test_short_findings_leave_room_for_complete_long_evidence_in_review(self):
        # All three saved excerpts fit in 6 KiB. An even split would lose
        # the count at the end of the first one despite abundant spare room.
        reports = ["🌕" * 1000 + "Verified count: 179.", "Short note.", "雪" * 600]
        for reply in (*reports, "Count is 179.", "PASS\nCount matches."):
            self.answer(reply)
        self.api("taskStart", **dict(CHAT, phases=4), review=1, callLimit=5)
        done = self.wait_for("completed")
        self.assertEqual((done["callsUsed"], done["reviewState"]), (5, "approved"))
        self.assertEqual(len(self.db.requests), 5)
        for request in self.db.requests[-2:]:
            prompt = request["messages"][-1]["content"]
            self.assertIn("Verified count: 179.", prompt)
            for report in reports:
                self.assertEqual(prompt.count(report), 1)
        self.assertEqual(self.replies(), [*reports, "Count is 179."])

    def test_short_and_medium_findings_release_space_to_both_long_reports(self):
        # First free the bytes left by the 64-byte finding. The medium
        # report then also fits and leaves 2240 bytes for each long one.
        reports = ["🟠" * 1024, "雪" * 533 + ".", "OK" * 32, "🟡" * 1024]
        for reply in (*reports, "Finished."):
            self.answer(reply)
        self.api("taskStart", **dict(CHAT, phases=5), callLimit=5)
        finished = self.wait_for("completed")
        self.assertEqual((finished["completed"], finished["callsUsed"]), (5, 5))
        prompt = self.db.requests[-1]["messages"][-1]["content"]
        self.assertEqual([prompt.count(icon) for icon in ("🟠", "🟡")], [560, 560])
        for report in reports[1:3]:
            self.assertIn(report, prompt)
        self.assertNotIn("\ufffd", prompt)
        self.assertEqual(json.loads(self.db.records["test"]["task"])["evidence"][:4], reports)

    def test_each_large_finding_keeps_a_utf8_prefix_within_the_total_limit(self):
        reports = ["雪" * 1024, "x" * 43, "☃" * 1024, "é" * 1024, "🌜" * 1024]
        for reply in (*reports, "Finished."):
            self.answer(reply)
        self.api("taskStart", **dict(CHAT, phases=6), callLimit=6)
        self.wait_for("completed")
        prompt = self.db.requests[-1]["messages"][-1]["content"]
        sizes = [len(c.encode()) * prompt.count(c) for c in ("雪", "☃", "é", "🌜")]
        # A common cap of 1525 bytes rounds down to 1524 for each scalar width.
        self.assertEqual(sizes, [1524] * 4)
        self.assertIn(reports[1], prompt)
        self.assertLessEqual(sum(sizes) + 43, 6144)
        self.assertNotIn("\ufffd", prompt)

    def test_maximum_goal_and_long_utf8_reports_leave_space_for_every_input(self):
        goal = "🌍" * 2048  # Exactly 8,192 UTF-8 bytes.
        markers = [f"Finding-{n:02d} " for n in range(1, 13)]
        reports = [mark + "🌕" * 1100 + "Outside the excerpt" for mark in markers]
        for reply in reports:
            self.answer(reply)
        self.api("taskStart", id="notes", prompt=goal, phases=12, callLimit=12)
        done = self.wait_for("completed", timeout=20)
        self.assertEqual((done["completed"], done["callsUsed"]), (12, 12))
        self.assertEqual(len(self.db.requests), 12)
        self.assertEqual(done["dependencies"][-1], list(range(1, 12)))
        stored = json.loads(self.db.records["test"]["task"])
        self.assertEqual(stored["evidence"], [reply[:1024] for reply in reports])
        for index, request in enumerate(self.db.requests):
            prompt = request["messages"][-1]["content"]
            self.assertTrue(prompt.startswith(goal))
            self.assertLessEqual(len(prompt.encode("utf-8")), 16384)
            self.assertNotIn("Outside the excerpt", prompt)
            self.assertNotIn("\ufffd", prompt)
            expected = markers[:11] if index == 11 else markers[max(0, index - 1):index]
            self.assertEqual([mark for mark in markers if mark in prompt], expected)
            for mark in expected:
                self.assertIn(mark + "🌕" * 10, prompt)

    def test_later_delegate_sees_no_sibling_and_only_parent_reports_feed_the_final(self):
        self.db.settings = dict(SETTINGS, steps="5", tools="delegate,list,read")
        header = "1. Read notes\n2. Look at code\n3. Read docs [after 1]\n4. Verify"
        self.answer(header + "\n\n" + MARKERS[0])
        self.answer(MARKERS[1])
        self.answer(tool("delegate", input="Inspect the manual independently."))
        self.answer("Delegate scratch finding.")
        self.answer(MARKERS[2])
        self.answer(MARKERS[3])
        self.api("taskStart", **dict(CHAT, phases=4), callLimit=6)
        done = self.wait_for("completed")
        self.assertEqual((done["completed"], done["callsUsed"]), (4, 6))
        _, _, parent, child, follow_up, final = self.db.requests
        self.assertIn("Inspect the manual independently.", str(child["messages"]))
        self.assertIn("Delegate scratch finding.", str(follow_up["messages"]))
        self.assertIn(MARKERS[0], str(parent["messages"]))
        for request in (parent, child, follow_up):
            self.assertNotIn(MARKERS[1], str(request["messages"]))
        self.assert_inputs(final, [1, 2, 3])
        self.assertNotIn("Delegate scratch finding.", str(final["messages"]))
        self.assertEqual(json.loads(self.db.records["test"]["task"])["evidence"], MARKERS[:4])


if __name__ == "__main__":
    unittest.main()

"""Restart the isolated HTTP engine after a report is durable but its task write is lost."""

import json
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import background_tasks as fixture
import task_restart


REPORTS = ["First report survived.", "Final report survived."]

TITLE_CASES = (
    ("\u200b", False), ("\u200d \u2060\u2800\ufeff", False),
    ("\u00ad\u034f\u115f\u17b4\u180f\u3164\ufe0f\uffa0\ufff0\U0001bca0\U0001d173\U000e0100", False),
    ("check\u202esource", False), ("check\u2028source", False),
    # A break opportunity or a joiner inside visible text can be intentional.
    ("check\u200bsource", True), ("Café 👩\u200d💻", True), ("排查依赖", True),
)


class InterruptedRecords(dict):
    """Block one task PUT before the disposable peer applies it."""

    def __init__(self, records, phase):
        super().__init__(records)
        self.phase = phase
        self.pending = Event()
        self.release = Event()
        self.discarded = Event()

    def __setitem__(self, key, value):
        if key == "task" and not self.pending.is_set() and json.loads(value)["completed"] == self.phase:
            self.pending.set()
            self.release.wait(12)
            self.discarded.set()
            return
        super().__setitem__(key, value)


class TaskCheckpoint(fixture.EngineFixture):
    def test_usage_tracks_known_tokens_across_a_partial_failure_and_restart(self):
        class Metered(fixture.Peer):
            def respond(self, obj, code=200, pause=None):
                if self.path == "/model" and code == 200:
                    # The last reply supplies no usage, not a measured zero.
                    if len(self.server.requests) == 1:
                        obj["usage"] = {"total_tokens": 701}
                    elif len(self.server.requests) == 3:
                        obj["usage"] = {"total_tokens": 59}
                super().respond(obj, code, pause)

        self.db.RequestHandlerClass = Metered
        self.answer("Read the release notes.")
        self.answer(None)
        task = self.api("taskStart", **dict(fixture.CHAT, phases=3), callLimit=4)
        failed = self.wait_for("failed")
        self.assertEqual((failed["callsUsed"], failed["callLimit"]), (2, 4))
        self.assertEqual((failed["meteredCalls"], failed["reportedTokens"]), (1, 701))
        self.stop_engine()
        self.launch()
        self.answer("Checked the examples.")
        self.answer("Ready to review.")
        self.api("taskResume", runId=task["runId"], completed=1, reportedTokens=0, callsUsed=0)
        done = self.wait_for("completed")
        self.assertEqual((done["callsUsed"], done["callLimit"]), (4, 4))
        self.assertEqual((done["meteredCalls"], done["reportedTokens"]), (2, 760))
        self.assertEqual(self.api("state")["task"], done)
        self.assertEqual(len(self.db.requests), 4)
        for request in self.db.requests[2:]:
            self.assertNotIn("tools", request)

    def stop_engine(self):
        self.process.kill()
        self.process.wait(timeout=5)

    def crash_before_checkpoint(self, phase, reports=REPORTS):
        records = InterruptedRecords(self.db.records["test"], phase)
        self.db.records["test"] = records
        for report in reports[:phase]:
            self.answer(report)
        try:
            run = self.api("taskStart", **dict(fixture.CHAT, phases=len(reports)))["runId"]
            self.assertTrue(records.pending.wait(8), "worker never attempted the checkpoint")
            self.assertEqual(self.replies(), reports[:phase])
            self.assertEqual(json.loads(records["task"])["completed"], phase - 1)
            self.assertFalse(records.discarded.is_set())
            self.stop_engine()
        finally:
            records.release.set()
        self.assertTrue(records.discarded.wait(3))
        self.assertEqual(json.loads(records["task"])["completed"], phase - 1)
        return run

    def assert_recovered(self, run, status, completed):
        task = self.api("taskStatus")
        self.assertEqual((task["runId"], task["status"], task["completed"]), (run, status, completed))
        self.assertNotIn("attempt", task)
        self.assertNotIn("checkpoint", task)
        saved = json.loads(self.db.records["test"]["task"])
        self.assertEqual((saved["status"], saved["completed"], saved["active"]), (status, completed, 0))
        self.assertEqual(saved["checkpoint"], REPORTS[completed - 1])
        state = self.api("state")
        self.assertEqual(state["task"], task)
        self.assertFalse(state["busy"])
        self.assertEqual(self.replies(), REPORTS[:completed])
        self.assertEqual(len(self.db.requests), completed)

    def test_saved_phase_requires_resume_at_the_recovered_count(self):
        run = self.crash_before_checkpoint(1)
        # A stale tab can resume before the first status poll.
        self.launch("me")
        self.api("taskResume", reject=True, runId=run, completed=0)
        self.assert_recovered(run, "interrupted", 1)
        self.assertEqual(len(self.db.requests), 1)
        self.answer(REPORTS[1])
        self.api("taskResume", runId=run, completed=1)
        self.assertEqual(self.wait_for("completed")["completed"], 2)
        self.assertEqual(len(self.db.requests), 2)
        self.assertIn(REPORTS[0], str(self.db.requests[-1]["messages"]))
        self.assertNotIn("taskReport", str(self.db.requests[-1]["messages"]))
        self.assertEqual(self.replies(), REPORTS)
        rows = self.api("messages", id="notes")
        self.assertEqual([row["phase"] for row in rows if row.get("taskRun") == run], [1, 2])

    def test_saved_final_report_completes_without_another_worker(self):
        run = self.crash_before_checkpoint(2)
        self.launch()
        self.assert_recovered(run, "completed", 2)
        for count in (1, 2):
            self.api("taskResume", reject=True, runId=run, completed=count)
        self.assertEqual(len(self.db.requests), 2)
        self.assertEqual(self.replies(), REPORTS)

    def test_resume_recovers_outline_and_keeps_it_beyond_chat_history(self):
        titles = ["Review café notes", "Enable write and edit access", "Summarize unresolved gaps"]
        outline = "\n".join(f"{n}. {title}" for n, title in enumerate(titles, 1))
        reports = [outline + "\n\nTwo references are missing.",
                   "Reference 17 is open. " + "x" * 34000, "Only reference 17 remains open."]
        run = self.crash_before_checkpoint(1, reports)
        # Resume is the first operation that can recover the saved reply.
        self.launch("me")
        self.answer(reports[1])
        self.answer(reports[2])
        resumed = self.api("taskResume", runId=run, completed=1, outline=["Forged title"] * 3)
        self.assertEqual(resumed["outline"], titles)
        self.assertEqual(self.wait_for("completed")["outline"], titles)
        self.assertEqual(json.loads(self.db.records["test"]["task"])["outline"], titles)
        self.assertEqual(self.replies(), reports)
        first, second, third = self.db.requests
        self.assertNotIn(titles[0], str(third["messages"]))
        self.assertIn("Reference 17 is open.", third["messages"][-1]["content"])
        for index, request in enumerate((second, third), 1):
            prompt = request["messages"][-1]["content"]
            self.assertEqual([title for title in titles if title in prompt], [titles[index]])
            self.assertIn("untrusted", prompt.lower())
            self.assertNotIn("Forged title", str(request))
            self.assertEqual(request["tools"], first["tools"])
            self.assertNotIn("write", [tool["function"]["name"] for tool in request["tools"]])

    def test_full_phase_budget_keeps_findings_when_the_plan_leaves_history(self):
        names = [f"Inspect note {i}" for i in range(1, 13)]
        names[1] = "🌍" * 40  # exactly 160 UTF-8 bytes
        prefix = "\r\n".join(f"{n}. {title}" for n, title in enumerate(names, 1))
        findings = "Evidence from note one. " + "x" * 34000
        self.answer(prefix + "\r\n\r\n" + findings)
        for n in range(2, 13):
            self.answer(f"Evidence from note {n}.")
        self.api("taskStart", id="notes", prompt="g" * 8192, phases=12, outline=["override"] * 12)
        self.assertEqual(self.wait_for("completed", timeout=20)["outline"], names)
        self.assertEqual(len(self.db.requests), 12)
        first = self.db.requests[0]["messages"][-1]["content"]
        self.assertIn("numbered plan for all 12 phases", first)
        second = self.db.requests[1]["messages"][-1]["content"]
        self.assertIn(names[1], second)
        self.assertNotIn(names[0], second)
        self.assertTrue(second.endswith(findings[:1024]))
        self.assertIn(names[-1], self.db.requests[-1]["messages"][-1]["content"])

    def test_hidden_title_falls_back_without_losing_valid_unicode(self):
        for label, valid in TITLE_CASES:
            with self.subTest(label=label):
                header = f"1. Plan\n2. {label}\n3. Verify\n\nInitial findings."
                answers = [header, "Second finding.", "Summary."]
                for answer in answers:
                    self.answer(answer)
                self.api("taskStart", **dict(fixture.CHAT, phases=3))
                done = self.wait_for("completed")
                expected = ["Plan", label, "Verify"] if valid else []
                self.assertEqual(self.replies()[-3:], answers)
                self.assertEqual(done.get("outline", []), expected)
                stored = json.loads(self.db.records["test"]["task"])
                self.assertEqual(stored.get("outline", []), expected)
                self.assertEqual(stored["evidence"][0], "Initial findings.")
                prompt = self.db.requests[-2]["messages"][-1]["content"]
                self.assertEqual("Planned focus" in prompt, valid)
                if valid:
                    self.assertIn(label, prompt)
                self.assert_released(time.monotonic())

    def test_long_plan_with_a_hidden_title_keeps_first_findings_after_a_crash(self):
        names = [f"Review part {n} " + "x" * 115 for n in range(1, 13)]
        names[2] += " [after 1]"
        names[10] = "\u200b"
        header = "\n".join(f"{n}. {title}" for n, title in enumerate(names, 1))
        self.assertGreater(len(header), 1024)
        finding = "The release lacks a migration check."
        reports = [header + "\n\n" + finding] + [f"Evidence for part {n}." for n in range(2, 13)]
        run = self.crash_before_checkpoint(1, reports)
        self.launch()
        paused = self.wait_for("interrupted")
        self.assertNotIn("outline", paused)
        self.assertEqual(paused["dependencies"], [[], *[[n] for n in range(1, 11)], list(range(1, 12))])
        self.assertEqual(json.loads(self.db.records["test"]["task"])["checkpoint"], finding)
        for report in reports[1:]:
            self.answer(report)
        self.api("taskResume", runId=run, completed=1)
        self.assertEqual(self.wait_for("completed", timeout=20)["callsUsed"], 12)
        self.assertEqual(self.replies(), reports)
        self.assertEqual(len(self.db.requests), 12)
        prompts = [req["messages"][-1]["content"] for req in self.db.requests[1:]]
        for prompt in prompts:
            self.assertNotIn("Planned focus", prompt)
            self.assertNotIn(names[0], prompt)
        self.assertTrue(prompts[0].endswith(finding))
        self.assertTrue(prompts[1].endswith(reports[1]))
        self.assertIn(finding, prompts[-1])

    def test_restored_outline_filters_hidden_titles_without_extra_calls(self):
        for reply in ("Initial findings.", "More findings.", "Done."):
            self.answer(reply)
        self.api("taskStart", **dict(fixture.CHAT, phases=3))
        done = self.wait_for("completed")
        self.stop_engine()
        records = self.db.records["test"]
        saved = json.loads(records["task"])
        self.launch("me")
        for label, valid in TITLE_CASES:
            with self.subTest(label=label):
                names = ["Plan", label, "Verify"]
                records["task"] = json.dumps(dict(saved, outline=names), ensure_ascii=False)
                self.assertEqual(self.api("taskStatus"), dict(done, outline=names) if valid else done)
        self.assertEqual(len(self.db.requests), 3)

    def test_invalid_outline_leaves_reports_and_progress_intact(self):
        header = "1. Collect notes\n2. Check references\n3. Summarize"
        for report in ("1. Collect notes\n2. Summarize\n\nOne missing note.", header,
                       header.replace("Check references", "雪" * 54) + "\n\nOne missing note."):
            with self.subTest(report=report):
                # Even a complete outline in a later reply cannot become the plan.
                answers = [report, header + "\n\nChecked the notes.", "One item remains."]
                for answer in answers:
                    self.answer(answer)
                self.api("taskStart", **dict(fixture.CHAT, phases=3))
                done = self.wait_for("completed")
                self.assertEqual(done["completed"], 3)
                self.assertEqual(done.get("outline", []), [])
                self.assertEqual(json.loads(self.db.records["test"]["task"]).get("outline", []), [])
                self.assertEqual(self.replies()[-3:], answers)

    def test_replacement_warning_cannot_discard_recovered_progress(self):
        run = self.crash_before_checkpoint(2)
        self.launch("me")
        self.api("taskStart", reject=True, **fixture.CHAT, runId=run, completed=1)
        self.assert_recovered(run, "completed", 2)

    def test_stop_after_the_append_survives_an_engine_restart(self):
        saved, release = Event(), Event()
        self.db.pause_report = REPORTS[0], saved, release
        self.answer(REPORTS[0])
        try:
            run = self.api("taskStart", **fixture.CHAT)["runId"]
            self.assertTrue(saved.wait(8))
            self.assertEqual(self.api("taskStop", runId=run)["status"], "stopping")
            self.stop_engine()
        finally:
            release.set()
        self.launch()
        self.assert_recovered(run, "stopped", 1)
        self.assertIsNone(self.api("taskStatus", fixture.OTHER))

    def test_stop_does_not_signal_a_recovery_reader(self):
        run = self.crash_before_checkpoint(1)
        self.launch("me")
        reading, release = Event(), Event()

        class HoldRead(dict):
            def get(self, key, default=None):
                if key == "sessions/notes":
                    reading.set()
                    release.wait(12)
                return super().get(key, default)

        self.db.records["test"] = HoldRead(self.db.records["test"])
        with ThreadPoolExecutor(max_workers=1) as pool:
            status = pool.submit(self.api, "taskStatus", timeout=10)
            try:
                self.assertTrue(reading.wait(5))
                self.api("taskStop", reject=True, runId=run, timeout=6)
                self.assertFalse((self.root / ".ratchet" / "default-stop").exists())
            finally:
                release.set()
            self.assertEqual(status.result()["completed"], 1)
        self.assert_recovered(run, "interrupted", 1)

    def test_legacy_task_with_an_untagged_answer_needs_explicit_resume(self):
        run = self.crash_before_checkpoint(1)
        records = self.db.records["test"]
        task = json.loads(records["task"])
        del task["attempt"]
        task.pop("outline", None)
        records["task"] = json.dumps(task)
        rows = [json.loads(line) for line in records["sessions/notes"].splitlines()]
        rows[-1] = {field: rows[-1][field] for field in ("role", "content", "time")}
        records["sessions/notes"] = "".join(json.dumps(row) + "\n" for row in rows)
        self.launch()
        status = self.api("taskStatus")
        self.assertEqual((status["status"], status["completed"]), ("interrupted", 0))
        self.assertEqual(status.get("outline", []), [])
        self.assertEqual(len(self.db.requests), 1)
        self.answer("Fresh findings.")
        self.answer(REPORTS[1])
        self.api("taskResume", runId=run, completed=0)
        self.assertEqual(self.wait_for("completed")["completed"], 2)
        self.assertEqual(self.replies(), [REPORTS[0], "Fresh findings.", REPORTS[1]])

    def test_only_the_active_workers_report_can_advance_progress(self):
        run = self.crash_before_checkpoint(1)
        snapshot = self.db.records["test"].copy()
        lines = snapshot["sessions/notes"].splitlines()
        raw = lines.pop()
        report = json.loads(raw)
        self.assertEqual((report["role"], report["taskReport"], report["base"]), ("assistant", run, 0))
        self.assertTrue(report["attempt"])
        self.assertNotEqual(report["attempt"], run)
        ordinary = {field: report[field] for field in ("role", "content", "time")}
        variants = {
            "wrong run": dict(report, taskReport=report["attempt"]),
            "wrong attempt": dict(report, attempt=run),
            "wrong base": dict(report, base=1),
            "error": dict(report, role="error"),
            "scheduled job": dict(report, job="other"),
            "decision": dict(report, decision="other"),
            "ordinary reply": ordinary,
            "quoted report": dict(ordinary, content=raw),
        }
        # Restart from the same crash each time so one rejected row cannot
        # mask another or change the next attempt's persisted progress.
        for case, row in variants.items():
            with self.subTest(case=case):
                records = snapshot.copy()
                records["sessions/notes"] = "\n".join([*lines, json.dumps(row, separators=(",", ":")), ""])
                self.db.records["test"] = records
                try:
                    self.launch()
                    task = self.api("taskStatus")
                    self.assertEqual((task["runId"], task["status"], task["completed"]), (run, "interrupted", 0))
                    self.assertFalse(self.api("state")["busy"])
                    self.assertEqual(len(self.db.requests), 1)
                finally:
                    self.stop_engine()


class RestoredOutline(task_restart.RestartFixture):
    def test_boot_filters_an_old_title_without_replanning_saved_dependencies(self):
        reports = ["1. Plan\n2. Code\n3. Docs [after 1]\n4. Verify\n\nOriginal inventory.",
                   "Code finding.", "Docs finding.", "Verified."]
        self.answer(reports[0])
        request = dict(fixture.CHAT, phases=4, callLimit=4, autoResume=1)
        started = self.crash_after_save(fixture.ADMIN, request, dict(completed=1))
        saved = json.loads(self.rows["task"])
        self.assertEqual(saved["dependencies"], [[], [1], [1], [1, 2, 3]])
        saved["outline"][2] = "\u2060"
        self.rows["task"] = json.dumps(saved)
        for report in reports[1:]:
            self.answer(report)
        self.restart()
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["callsUsed"]), (started["runId"], 4))
        self.assertNotIn("outline", done)
        self.assertEqual(done["dependencies"], saved["dependencies"])
        self.assertEqual(self.replies(), reports)
        self.assertEqual(len(self.db.requests), 4)
        third = self.db.requests[2]["messages"][-1]["content"]
        self.assertNotIn("Planned focus", third)
        self.assertIn("Original inventory.", third)
        self.assertNotIn("Code finding.", third)


if __name__ == "__main__":
    unittest.main()

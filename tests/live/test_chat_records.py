"""Replay the caption trial without treating an answer as execution evidence."""
import json
from pathlib import Path

from cases import cases, exact_reply
from evidence import final_answer, supported
from record_checks import RecordChecks


class ChatLimit(RecordChecks):
    @classmethod
    def setUpClass(cls):
        docs = Path(__file__).resolve().parents[2] / "docs"
        cls.records = json.loads((docs / "chat-limit-runs.json").read_text(encoding="utf-8"))

    def test_chat_limit(self):
        self.assertEqual(self.records["request"], cases["caption"])
        before, reference, after = self.records["attempts"]
        self.assertEqual([x["agent"] for x in (before, reference, after)], ["before", "reference", "after"])
        for attempt in (before, reference, after):
            self.assertRegex(attempt["revision"], r"^[a-f0-9]{40}$")
            self.assertEqual(len(attempt["calls"]), attempt["model_requests"])
            for call in attempt["calls"]:
                self.assertEqual(set(call), {"bytes", "tools"})
                self.assertGreater(call["bytes"], 0)
                self.assertGreaterEqual(call["tools"], 0)
            if attempt["status"] == "timeout":
                self.assertIs(attempt, reference)
                self.assertEqual(attempt["limit_seconds"], 1800)
                self.assertNotIn("result", attempt)
                self.assertNotIn("ok", attempt)
                partial = attempt["partial"]
                self.assertEqual((partial["case"], partial["changed"]), ("caption", False))
                self.assertEqual(partial["snapshot"], before["result"]["snapshot"])
                self.assertIsNone(partial["trace_ok"])
                self.assertNotIn("text", partial)
                continue
            self.assertEqual(attempt["status"], "scored")
            row = attempt["result"]
            self.assertGreater(row["seconds"], 0)
            self.assertEqual((row["case"], row["changed"]), ("caption", False))
            self.check_saved_files([{**row, **row["snapshot"]}])
            self.assertIs(row["exact_reply_ok"], exact_reply("caption", row["text"], False))
            self.assertIs(row["trace_ok"], supported("caption", row["trace"]))
            if attempt is not reference:
                self.assertEqual(row["actions"], [e["tool"] for e in row["trace"]])
                self.assertIs(row["answered"], final_answer(row["completed"], row["text"]))
                self.assertRegex(attempt["engine_sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual(before["model_requests"], 4)
        self.assertEqual(reference["model_requests"], 1)
        self.assertTrue(before["result"]["ok"])
        self.assertEqual(before["result"]["snapshot"], after["result"]["snapshot"])
        self.assertFalse(before["result"]["exact_reply_ok"])
        self.assertFalse(before["result"]["trace_ok"])
        self.assertEqual(after["model_requests"], 0)
        self.assertEqual(after["result"]["actions"], ["preview_tool"])
        for field in ("ok", "exact_reply_ok", "trace_ok", "answered", "completed"):
            self.assertIs(after["result"][field], True)

    def test_file_regression(self):
        from regress import baseline, same

        previous = baseline()
        records = self.records["file_regression"]
        self.assertEqual(records["base"], "tests/live/regress.py")
        for attempt in records["tasks"]:
            case, changed = attempt["case"], attempt["changed"]
            self.assertGreater(attempt["model_requests"], 0)
            original = previous.pop((case, changed))
            row = {**original, **attempt["delta"]}
            self.assertEqual(set(attempt["delta"]), {"seconds"})
            self.assertGreater(row["seconds"], 0)
            self.assertTrue(same(row, {**original, "seconds": row["seconds"]}))
            self.check_saved_files([{**row, **row["snapshot"]}])
            self.assertTrue(supported(case, row["trace"]))
            self.assertTrue(final_answer(row["completed"], row["text"]))
        self.assertEqual(previous, {})

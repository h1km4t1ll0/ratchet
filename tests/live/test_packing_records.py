"""Replay the three frozen packing turns without inferring answers from file grades."""
import json
import math
from pathlib import Path

from cases import cases, exact_reply
from evidence import final_answer, supported
from record_checks import RecordChecks
from regress import baseline, same, unique


class Packing(RecordChecks):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[2] / "docs" / "packing-runs.json"
        cls.records = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)

    def test_packing_turns(self):
        records = self.records
        self.assertEqual(records["request"], cases["packing"])
        self.assertEqual(records["model"], "Qwen3.5-0.8B")
        self.assertRegex(records["model_sha256"], r"^[0-9a-f]{64}$")
        base, reference, fixed = records["attempts"]
        self.assertEqual([x["agent"] for x in (base, reference, fixed)], ["base", "reference", "fixed"])
        for record in (base, reference, fixed):
            self.assertRegex(record["revision"], r"^[a-f0-9]{40}$")
            self.assertIs(type(record["model_requests"]), int)
            self.assertEqual(len(record["calls"]), record["model_requests"])
            for call in record["calls"]:
                self.assertEqual(set(call), {"bytes", "tools"})
                self.assertTrue(all(type(value) is int for value in call.values()))
                self.assertGreater(call["bytes"], 0)
                self.assertGreaterEqual(call["tools"], 0)
            if record["status"] == "timeout":
                self.assertIs(record, reference)
                self.assertEqual(record["limit_seconds"], 1800)
                self.assertNotIn("result", record)
                self.assertNotIn("ok", record)
                self.assertEqual(record["model_requests"], 5)
                partial = record["partial"]
                self.assertEqual(set(partial), {"case", "changed", "trace", "trace_ok", "snapshot"})
                self.assertEqual((partial["case"], partial["changed"]), ("packing", False))
                self.assertIs(partial["trace_ok"], supported("packing", partial["trace"]))
                self.assertEqual(partial["trace"], [
                    {"tool": "compact_context", "path": None, "success": True}
                ] * 4)
                self.assertEqual(partial["snapshot"], base["result"]["snapshot"])
                continue
            self.assertEqual(record["status"], "scored")
            row = record["result"]
            self.assertEqual((row["case"], row["changed"]), ("packing", False))
            self.check_saved_files([{**row, **row["snapshot"]}])
            self.assertIs(row["trace_ok"], supported("packing", row["trace"]))
            self.assertIs(row["exact_reply_ok"], exact_reply("packing", row["text"], False))
            if record is not reference:
                self.assertRegex(record["engine_sha256"], r"^[a-f0-9]{64}$")
                self.assertIn(type(row["seconds"]), (int, float))
                self.assertTrue(math.isfinite(row["seconds"]))
                self.assertGreater(row["seconds"], 0)
                self.assertIs(row["answered"], final_answer(row["completed"], row["text"]))
                self.assertEqual(row["actions"], [e["tool"] for e in row["trace"]])
        self.assertEqual(reference["status"], "timeout")
        pin = json.loads(Path(__file__).with_name("reference.json").read_text(encoding="utf-8"))
        self.assertEqual(reference["revision"], pin["revision"])
        self.assertEqual(base["result"]["snapshot"], fixed["result"]["snapshot"])
        self.assertEqual(base["result"]["actions"], ["sum_csv", "read", "read", "read"])
        self.assertIs(base["result"]["trace_ok"], False)
        self.assertIs(base["result"]["completed"], True)
        self.assertIs(fixed["result"]["completed"], True)
        self.assertEqual(base["model_requests"], 6)
        self.assertEqual(len(base["result"]["trace"]), 4)
        self.assertTrue(all(call["success"] is False for call in base["result"]["trace"]))
        self.assertFalse(base["result"]["answered"])
        self.assertFalse(base["result"]["exact_reply_ok"])
        self.assertTrue(base["result"]["ok"])
        self.assertEqual(fixed["model_requests"], 0)
        self.assertEqual(fixed["result"]["actions"], ["preview_tool"])
        for key in ("answered", "trace_ok", "exact_reply_ok", "ok"):
            self.assertIs(fixed["result"][key], True)

    def test_file_regressions(self):
        records = self.records["file_regressions"]
        self.assertEqual(records["base"], "tests/live/regress.py")
        self.assertEqual(len(records["attempts"]), 2)
        first, last = records["attempts"]
        self.assertEqual(first["engine_sha256"], self.records["attempts"][0]["engine_sha256"])
        self.assertNotEqual(first["engine_sha256"], last["engine_sha256"])
        for suite in records["attempts"]:
            self.assertRegex(suite["revision"], r"^[a-f0-9]{40}$")
            self.assertRegex(suite["engine_sha256"], r"^[a-f0-9]{64}$")
            prior = baseline()
            requests = successful = 0
            for turn in suite["tasks"]:
                case, changed = turn["case"], turn["changed"]
                self.assertIs(type(changed), bool)
                self.assertIs(type(turn["model_requests"]), int)
                self.assertGreater(turn["model_requests"], 0)
                requests += turn["model_requests"]
                original = prior.pop((case, changed))
                self.assertEqual(set(turn["delta"]), {"seconds"})
                row = {**original, **turn["delta"]}
                self.assertTrue(same(row, {**original, "seconds": row["seconds"]}))
                self.assertIn(type(row["seconds"]), (int, float))
                self.assertTrue(math.isfinite(row["seconds"]))
                self.assertGreater(row["seconds"], 0)
                self.check_saved_files([{**row, **row["snapshot"]}])
                for name in ("ok", "trace_ok", "completed", "answered"):
                    self.assertIs(row[name], True)
                self.assertTrue(supported(case, row["trace"]))
                self.assertTrue(final_answer(row["completed"], row["text"]))
                self.assertTrue(all(call["success"] is True for call in row["trace"]))
                successful += len(row["trace"])
            self.assertFalse(prior)
            self.assertEqual((requests, successful), (57, 43))

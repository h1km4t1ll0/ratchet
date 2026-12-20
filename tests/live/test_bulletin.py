"""Recompute the three independent grades on the frozen notification task."""

import hashlib
import json
from pathlib import Path

from cases import cases, exact_reply, workspace
from evidence import final_answer, supported
from record_checks import RecordChecks
from regress import baseline


class Notification(RecordChecks):
    @classmethod
    def setUpClass(cls):
        docs = Path(__file__).resolve().parents[2] / "docs"
        cls.records = json.loads((docs / "bulletin-runs.json").read_text(encoding="utf-8"))

    def test_paired_trial_and_separate_regression(self):
        data = self.records
        self.assertEqual(data["request"], cases["bulletin"])
        self.assertRegex(data["model_sha256"], r"^[0-9a-f]{64}$")
        attempts = data["attempts"]
        self.assertEqual([(a["agent"], a["changed"]) for a in attempts], [
            ("before", False), ("reference", False), ("after", False), ("after", True),
        ])
        for attempt in attempts:
            changed = attempt["changed"]
            with self.subTest(agent=attempt["agent"], changed=changed):
                self.assertEqual(attempt["case"], "bulletin")
                self.assertGreater(attempt["model_requests"], 0)
                self.assertRegex(attempt["revision"], r"^[0-9a-f]{40}$")
                if attempt["agent"] == "reference":
                    self.assertEqual(attempt["status"], "timeout")
                    self.assertEqual(attempt["limit_seconds"], 1800)
                    self.assertEqual(attempt["model_requests"], 1)
                    self.assertNotIn("result", attempt)
                    self.assertNotIn("ok", attempt)
                    partial = attempt["partial"]
                    self.assertNotIn("ok", partial)
                    self.assertNotIn("text", partial)
                    self.assertEqual(partial["case"], "bulletin")
                    self.assertIs(partial["changed"], changed)
                    self.assertIsNone(partial["trace"])
                    self.assertIsNone(partial["trace_ok"])
                    # This is a snapshot at interruption, never a final file grade.
                    hashes = {k: hashlib.sha256(v.encode()).hexdigest() for k, v in workspace("bulletin").items()}
                    self.assertEqual(partial["snapshot"], {
                        "inputs_sha256": hashes, "files_sha256": hashes, "changes": {},
                    })
                    continue
                self.assertRegex(attempt["binary_sha256"], r"^[0-9a-f]{64}$")
                self.assertEqual(attempt["status"], "finished")
                row = attempt["result"]
                self.assertEqual((row["case"], row["changed"]), ("bulletin", changed))
                self.assertIs(row["exact_reply_ok"], exact_reply("bulletin", row["text"], changed))
                self.assertIs(supported("bulletin", row["trace"]), row["trace_ok"])
                self.check_saved_files([{**row, **row["snapshot"]}])
                self.assertIs(final_answer(row["completed"], row["text"]), row["answered"])
                self.assertEqual(row["actions"], [e["tool"] for e in row["trace"]])
                if attempt["agent"] == "before":
                    self.assertEqual(attempt["model_requests"], 5)
                    self.assertTrue(row["ok"] and row["trace_ok"])
                    self.assertFalse(row["answered"] or row["exact_reply_ok"])
                    self.assertEqual(row["actions"], ["read", "sum_csv"])
                    self.assertIs(row["trace"][1]["success"], False)
                else:
                    self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"] and row["exact_reply_ok"])
                    self.assertEqual(row["actions"], ["read"])
                    self.assertEqual(attempt["model_requests"], 1)
                    size = len(workspace("bulletin", changed)["notice.txt"].encode())
                    self.assertEqual(row["text"], str(size))
                    self.assertEqual(attempt["byte_receipt"], {
                        "path": "notice.txt", "unit": "bytes", "count": size, "bytes": size,
                    })

    def test_reconstruct_full_regression_with_the_same_engine(self):
        regression = self.records["regression"]
        for after in self.records["attempts"][-2:]:
            self.assertEqual(after["revision"], regression["revision"])
            self.assertEqual(after["binary_sha256"], regression["binary_sha256"])
        prior = baseline()
        self.assertEqual(len(prior), 16)
        rows = []
        for turn in regression["turns"]:
            self.assertIs(type(turn["model_requests"]), int)
            self.assertGreater(turn["model_requests"], 0)
            self.assertGreater(turn["seconds"], 0)
            key = turn["case"], turn["changed"]
            row = prior.pop(key)
            self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
            self.assertTrue(all(call["success"] is True for call in row["trace"]))
            rows.append({**row, "seconds": turn["seconds"]})
        self.assertFalse(prior)
        payload = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
        self.assertEqual(hashlib.sha256(payload).hexdigest(), regression["scores_sha256"])

    def test_scheduler_recheck_reconstructs_both_notification_scores(self):
        repeat = self.records["scheduler_recheck"]
        self.assertRegex(repeat["revision"], r"^[0-9a-f]{40}$")
        self.assertRegex(repeat["binary_sha256"], r"^[0-9a-f]{64}$")
        rows = []
        for attempt, turn in zip(self.records["attempts"][-2:], repeat["turns"], strict=True):
            self.assertIs(attempt["changed"], turn["changed"])
            self.assertEqual(turn["model_requests"], 1)
            self.assertGreater(turn["seconds"], 0)
            rows.append({**attempt["result"], "seconds": turn["seconds"]})
        payload = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
        self.assertEqual(hashlib.sha256(payload).hexdigest(), repeat["scores_sha256"])

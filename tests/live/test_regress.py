"""Log comparison must never award passes for partial or ambiguous evidence."""

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import unittest

from regress import baseline, compare


MODEL = 'MODEL {"bytes":900,"tools":1}'


class Regression(unittest.TestCase):
    def setUp(self):
        self.expected = baseline()
        self.key = next(iter(self.expected))
        name, changed = self.key
        self.row = deepcopy(self.expected[self.key])
        self.start = f"BEGIN ratchet {name}" + (" --changed" if changed else "")
        self.one = {self.key: self.expected[self.key]}

    def status(self, row):
        return compare([self.start, MODEL, "SCORE " + json.dumps(row)], self.one)[0][1]

    def test_reconstruct_published_recheck(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "line-count-runs.json"
        record = json.loads(path.read_text(encoding="utf-8"))["file_recheck"]
        self.assertRegex(record["revision"], r"^[a-f0-9]{40}$")
        self.assertRegex(record["binary_sha256"], r"^[a-f0-9]{64}$")
        rows = []
        remaining = self.expected.copy()
        for turn in record["turns"]:
            self.assertIs(type(turn["model_requests"]), int)
            self.assertGreater(turn["model_requests"], 0)
            self.assertGreater(turn["seconds"], 0)
            row = remaining.pop((turn["case"], turn["changed"]))
            rows.append({**row, "seconds": turn["seconds"]})
        self.assertFalse(remaining)
        self.assertEqual(sum(turn["model_requests"] for turn in record["turns"]), 57)
        calls = [call for row in rows for call in row["trace"]]
        self.assertEqual(len(calls), 43)
        self.assertTrue(all(call["success"] is True for call in calls))
        payload = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
        self.assertEqual(hashlib.sha256(payload).hexdigest(), record["scores_sha256"])

    def test_exact_results_without_timing(self):
        self.assertEqual(len(self.expected), 16)
        lines = []
        for (case, changed), result in self.expected.items():
            lines.append(f"BEGIN ratchet {case}" + (" --changed" if changed else ""))
            lines.append(MODEL)
            lines.append("SCORE " + json.dumps({**result, "seconds": 0.3}))
        self.assertEqual([status for _, status in compare(lines, self.expected)], ["match"] * 16)

    def test_checks_every_field_and_keeps_raw_values_out_of_diagnostics(self):
        for field in self.row.keys() - {"seconds", "case", "changed"}:
            with self.subTest(field=field):
                self.assertEqual(self.status({**self.row, field: "PRIVATE"}), "changed " + field)
                self.assertEqual(self.status({k: v for k, v in self.row.items() if k != field}), "changed " + field)
        self.assertEqual(self.status({**self.row, "ok": 1}), "changed ok")
        self.assertEqual(self.status({**self.row, "PRIVATE": True}), "changed extra fields")
        self.row["trace"][0]["success"] = False
        self.row["snapshot"]["files_sha256"] = {}
        self.assertEqual(set(self.status(self.row).removeprefix("changed ").split(", ")), {"trace", "snapshot"})

    def test_missing_interrupted_and_timed_out_are_distinct(self):
        self.assertEqual(compare([], self.one), [(self.key, "missing")])
        self.assertEqual(compare([self.start], self.one), [(self.key, "incomplete")])
        timeout = 'TIMEOUT ' + json.dumps({"case": self.key[0], "limit_seconds": 1800})
        self.assertEqual(compare([self.start, timeout], self.one), [(self.key, "timeout")])
        with self.assertRaises(ValueError):
            compare([self.start, timeout, self.start, 'SCORE ' + json.dumps(self.row)], self.one)

    def test_requires_a_model_request_for_each_score(self):
        score = 'SCORE ' + json.dumps(self.row)
        for lines in [[self.start, score], [MODEL, self.start, score], [self.start, MODEL, score, MODEL],
                      [self.start, 'MODEL {"bytes":true,"tools":3}', score],
                      [self.start, 'MODEL {"bytes":3,"tools":-1}', score],
                      [self.start, 'MODEL {"bytes":1,"tools":0,"tools":2}', score]]:
            with self.assertRaises(ValueError):
                compare(lines, self.one)
        self.assertEqual(compare([self.start, MODEL, MODEL, score], self.one), [(self.key, "match")])

    def test_rejects_mixed_logs_duplicates_and_invalid_metadata(self):
        score = 'SCORE ' + json.dumps(self.row)
        for lines in [[score], [self.start, MODEL, score, score], ['BEGIN reference ' + self.key[0], score],
                      [self.start, self.start], [self.start, 'SCORE {"case":"x","case":"y"}'],
                      [self.start, 'SCORE []'], ['BEGIN ratchet unknown-task'], [self.start, 'SCORE {']]:
            with self.assertRaises(ValueError):
                compare(lines, self.one)
        for changes in [{"case": "different"}, {"changed": 0}, {"seconds": -1},
                        {"seconds": True}, {"seconds": float("nan")}]:
            with self.assertRaises(ValueError):
                self.status({**self.row, **changes})

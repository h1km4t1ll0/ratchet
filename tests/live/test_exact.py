"""One completed read can still end in a wrong answer."""

import json
from hashlib import sha256
import unittest

from cases import workspace
from exact import summarize, turns


class Scores(unittest.TestCase):
    def setUp(self):
        files = {path: sha256(value.encode()).hexdigest() for path, value in workspace("parcel").items()}
        self.result = {
            "case": "parcel", "changed": False, "text": "7", "answered": True, "completed": True,
            "seconds": 0.1, "ok": True, "exact_reply_ok": True, "trace_ok": True,
            "snapshot": {"inputs_sha256": files, "files_sha256": files, "changes": {}},
            "actions": ["read"], "trace": [{"tool": "read", "success": True, "path": "shipment.txt"}]
        }
        self.calls = [{"bytes": 234, "tools": 2}]

    def score(self, **changes):
        return summarize("ratchet", "parcel", False, self.calls, dict(self.result, **changes))

    def test_artifacts_alone_do_not_score_the_answer(self):
        self.assertEqual(self.score()["status"], "pass")
        wrong = self.score(text="85 crates", exact_reply_ok=False)
        self.assertTrue(wrong["files"])
        self.assertEqual(wrong["successful"], 1)
        self.assertTrue(wrong["wrong_answer"])
        self.assertEqual(wrong["status"], "failed")
        missing = self.score(text="", exact_reply_ok=False, answered=False)
        self.assertFalse(missing["wrong_answer"])
        self.assertFalse(missing["answered"])
        guess = self.score(actions=[], trace=[], trace_ok=False)
        self.assertTrue(guess["exact"])
        self.assertFalse(guess["evidence"])
        self.assertEqual(guess["status"], "failed")

    def test_unknown_evidence_is_preserved(self):
        row = dict(self.result, reason=None, trace=None, trace_ok=None)
        score = summarize("reference", "parcel", False, [], row)
        self.assertIsNone(score["successful"])
        self.assertIsNone(score["evidence"])
        self.assertEqual(score["status"], "failed")
        self.assertEqual(score["model_requests"], 0)

    def test_round_limit_is_a_scored_failure_without_an_answer(self):
        for reason in ("round_limit", "provider_unavailable"):
            row = dict(self.result, reason=reason, text="Stopped", exact_reply_ok=False)
            score = summarize("reference", "parcel", False, self.calls, row)
            self.assertEqual(score["status"], "failed")
            self.assertFalse(score["answered"])
            self.assertFalse(score["wrong_answer"])
            self.assertEqual(score["reason"], reason)

    def test_missing_evidence_and_unexpected_arguments(self):
        for key in ("trace", "snapshot", "actions", "text", "exact_reply_ok"):
            with self.assertRaises(ValueError):
                summarize("ratchet", "parcel", False, [], {k: v for k, v in self.result.items() if k != key})
        with self.assertRaises(ValueError):
            self.score(trace=[dict(self.result["trace"][0], input="private")])
        private = dict(self.result, reason="private operational note")
        score = summarize("reference", "parcel", False, [], private)
        self.assertNotIn("private", json.dumps(score))
        self.assertFalse(score["answered"])

    def test_invalid_claims_are_rejected(self):
        for changed in [
            {"text": "85 crates"}, {"trace_ok": 1}, {"answered": 1}, {"completed": 1},
            {"actions": []}, {"seconds": -1}, {"seconds": float("inf")}, {"changed": 0},
            {"snapshot": {}}, {"ok": 1}, {"exact_reply_ok": 1},
            {"trace": [{"tool": "read", "path": "shipment.txt", "success": 1}]},
        ]:
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                self.score(**changed)

    def test_matched_clock_and_socket_timeouts_never_earn_a_grade(self):
        start = "BEGIN ratchet bulletin --changed"
        other = "BEGIN reference bulletin --changed"
        record = {"case": "bulletin", "changed": True, "limit_seconds": 600}
        stop = "TIMEOUT " + json.dumps(record)
        for rows in ([start, stop], [other, stop], [other, "PARTIAL null", stop],
                     *([start, "TIMEOUT " + json.dumps(dict(record, op=op))] for op in ("chat", "messages"))):
            result, = turns(rows)
            self.assertEqual(result["status"], "timeout")
            self.assertEqual(result["limit_seconds"], 600)
            self.assertNotIn("files", result)
            self.assertNotIn("answered", result)
        for agent, change in ((start, dict(changed=False)), (start, dict(changed=1)),
                              (other, dict(op="chat")), (start, dict(op="other")),
                              (other, dict(limit_seconds=601)), (start, dict(case="roster"))):
            with self.assertRaises(ValueError):
                list(turns([agent, "TIMEOUT " + json.dumps(dict(record, **change))]))
        for rows in ([start, "PARTIAL null", stop], [other, stop, stop]):
            with self.assertRaises(ValueError):
                list(turns(rows))

    def test_no_grade_for_timeout_or_interruption(self):
        partial = {k: self.result[k] for k in ("case", "changed", "trace", "trace_ok", "snapshot")}
        request = "MODEL " + json.dumps(self.calls[0])
        score = "SCORE " + json.dumps(self.result)
        start = "BEGIN reference parcel"
        stop = 'TIMEOUT {"case":"parcel","limit_seconds":1800}'
        first = [start, request, "PARTIAL " + json.dumps(partial)]
        timeout, passed = turns(first + [stop, "BEGIN ratchet parcel", score])
        self.assertEqual(timeout["status"], "timeout")
        self.assertEqual(timeout["model_requests"], 1)
        self.assertEqual(timeout["successful"], 1)
        self.assertFalse({"files", "answered", "wrong_answer", "exact", "evidence"} & set(timeout))
        self.assertEqual(passed["model_requests"], 0)
        self.assertEqual(passed["status"], "pass")
        for rows in ([start, stop], [start, "PARTIAL null", stop]):
            only, = turns(rows)
            self.assertEqual(only["status"], "timeout")
            self.assertNotIn("actions", only)
        for events in [[], [start, "PARTIAL null", score], first, first + [score], first + [request], [score], [start, start],
                       [start, 'MODEL {"bytes":1,"tools":0,"tools":0}', stop],
                       [start, "PARTIAL " + json.dumps(self.result), stop],
                       [start, stop.replace("parcel", "other")]]:
            with self.subTest(events=events), self.assertRaises(ValueError):
                list(turns(events))

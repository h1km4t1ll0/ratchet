"""Recompute the original paired records from process-local observations."""

import json
from pathlib import Path

from booking import PROMPT
from exact import files_ok
from pair_score import evaluate
from regress import same, unique
from record_checks import RecordChecks


def read(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)


def lines(attempt):
    for tag, payload in attempt["events"]:
        value = payload if isinstance(payload, str) else json.dumps(payload, allow_nan=False)
        yield f"{tag} {value}"


class PublishedBooking(RecordChecks):
    def test_paired_evidence(self):
        suite = Path(__file__).resolve().parent
        docs = suite.parents[1] / "docs"
        archive = read(docs / "booking-runs.json")
        self.assertEqual(archive["prompt"], PROMPT)
        self.assertEqual(archive["model_sha256"], read(docs / "shipment-runs.json")["model_sha256"])
        self.assertEqual(archive["reference_revision"], read(suite / "reference.json")["revision"])
        attempts = archive["attempts"]
        self.assertEqual(attempts[0]["driver"], attempts[1]["driver"])
        grades = []
        for attempt in attempts:
            self.assertRegex(attempt["driver"], r"^[0-9a-f]{40}$")
            result = evaluate(lines(attempt))
            self.assertTrue(same(result, attempt["outcome"]))
            if result["agent"] == "ratchet":
                self.assertRegex(attempt["binary_sha256"], r"^[0-9a-f]{64}$")
                self.assertTrue(result["verified_reuse"])
                self.assertTrue(result["offline_success"])
                self.assertTrue(result["first"]["approved"])
                for phase in ("first", "repeat"):
                    turn = result[phase]
                    self.assertEqual((turn["model_requests"], turn["blocked"]), (0, 0))
                    self.assertEqual((turn["actions"], turn["successful"]), (2, 2))
                    self.assertTrue(turn["files"] and turn["exact"] and turn["answered"])
            grades.append(result)
        self.assertEqual([grade["agent"] for grade in grades], ["ratchet", "reference", "ratchet"])
        self.assertNotEqual(attempts[0]["binary_sha256"], attempts[2]["binary_sha256"])
        self.assertNotEqual(attempts[0]["driver"], attempts[2]["driver"])
        # Independent runs must each establish a fresh installation.
        installations = []
        for attempt in (attempts[0], attempts[2]):
            turns = [body for tag, body in attempt["events"] if tag == "SCORE"]
            self.assertEqual(len(turns), 2)
            self.assertEqual(turns[0]["generation_sha256"], turns[1]["generation_sha256"])
            installations.append(turns[0]["generation_sha256"])
        self.assertNotEqual(*installations)

        reference = grades[1]
        self.assertEqual(reference["first"]["status"], "timeout")
        self.assertEqual(reference["first"]["limit_seconds"], 1800)
        self.assertEqual(reference["first"]["model_requests"], 7)
        self.assertIsNone(reference["first"]["actions"])
        self.assertNotIn("answered", reference["first"])
        self.assertNotIn("offline_success", reference)
        self.assertNotIn("repeat", reference)
        self.assertEqual(reference["unattempted"], "first_timeout")
        partial, = [body for tag, body in attempts[1]["events"] if tag == "PARTIAL"]
        self.assertTrue(files_ok("booking", False, partial["snapshot"]))
        self.assertIsNone(partial["trace"])

    def test_only_projected_synthetic_evidence_is_public(self):
        docs = Path(__file__).resolve().parents[2] / "docs"
        for name in ("booking-runs.json", "booking-repeat.json"):
            with self.subTest(name=name):
                self.check_projected_evidence(read(docs / name))

    def check_projected_evidence(self, archive):
        self.assertEqual(set(archive), {"prompt", "model_sha256", "reference_revision", "attempts"})
        snapshot_fields = {"inputs_sha256", "files_sha256", "changes"}
        partial = {"case", "changed", "trace", "trace_ok", "snapshot"}
        shared = partial | {"chat", "text", "exact_reply_ok", "ok", "seconds", "actions"}
        ratchet = shared | {"history_checked", "completed", "answered", "binding", "generation_sha256",
                            "installed_before", "approved", "approval_seconds"}
        reference = shared | {"process", "task", "reason"}
        for attempt in archive["attempts"]:
            local = attempt["outcome"]["agent"] == "ratchet"
            allowed = {"driver", "events", "outcome"}
            self.assertEqual(set(attempt), allowed | {"binary_sha256"} if local else allowed)
            for tag, payload in attempt["events"]:
                if tag == "SCORE":
                    self.assertEqual(set(payload), ratchet if local else reference)
                if tag == "PARTIAL" and payload is not None:
                    self.assertEqual(set(payload), partial)
                if tag not in ("SCORE", "PARTIAL") or not payload:
                    continue
                snap = payload["snapshot"]
                if snap is not None:
                    self.assertTrue(files_ok("booking", payload["changed"], snap))
                    self.assertEqual(set(snap), snapshot_fields)
                    self.assertEqual(snap["changes"], {})
                    for kind in ("inputs_sha256", "files_sha256"):
                        self.assertEqual(set(snap[kind]), {"archive.txt", "booking.txt"})
                        for digest in snap[kind].values():
                            self.assertRegex(digest, "^[0-9a-f]{64}$")
                for step in payload["trace"] or []:
                    self.assertIn(step["path"], (None, "booking.txt", "archive.txt"))

    def test_regression_on_the_same_engine(self):
        docs = Path(__file__).resolve().parents[2] / "docs"
        archive = read(docs / "booking-runs.json")
        suite = read(docs / "booking-regressions.json")
        latest = archive["attempts"][-1]
        self.assertEqual(suite["revision"], latest["driver"])
        self.assertEqual(suite["engine_sha256"], latest["binary_sha256"])
        self.assertEqual(suite["model_sha256"], archive["model_sha256"])
        self.check_file_regressions(suite)

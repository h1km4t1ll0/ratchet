"""Re-score the independent booking replication and bind its file regression."""

from pathlib import Path

from booking import PROMPT
from exact import files_ok
from pair_score import evaluate
from record_checks import RecordChecks
from regress import same
from test_booking_archive import lines, read


suite = Path(__file__).resolve().parent
docs = suite.parents[1] / "docs"


class BookingRepeat(RecordChecks):
    def test_paired_replication(self):
        previous = read(docs / "booking-runs.json")
        current = read(docs / "booking-repeat.json")
        self.assertEqual(current["prompt"], PROMPT)
        self.assertEqual(current["model_sha256"], previous["model_sha256"])
        self.assertEqual(current["reference_revision"], read(suite / "reference.json")["revision"])
        ratchet, reference, confirmation, strict = current["attempts"]
        self.assertEqual(ratchet["driver"], reference["driver"])
        drivers = {attempt["driver"] for attempt in (ratchet, confirmation, strict)}
        self.assertEqual(len(drivers), 3)
        self.assertTrue(drivers.isdisjoint(item["driver"] for item in previous["attempts"]))
        for attempt in current["attempts"]:
            self.assertRegex(attempt["driver"], r"^[a-f0-9]{40}$")
            name = "reference" if attempt is reference else "ratchet"
            grade = evaluate(lines(attempt))
            self.assertTrue(same(grade, attempt["outcome"]))
            self.assertEqual(grade["agent"], name)
            for tag, payload in attempt["events"]:
                if tag in ("SCORE", "PARTIAL") and payload and payload["snapshot"] is not None:
                    self.assertTrue(files_ok("booking", payload["changed"], payload["snapshot"]))
        self.assertEqual(ratchet["events"][0], ["PAIR", "ratchet booking"])
        for attempt in (confirmation, strict):
            self.assertEqual(attempt["events"][0], ["PAIR", "ratchet booking/2"])
            self.assertEqual(attempt["binary_sha256"], ratchet["binary_sha256"])
        self.assertRegex(ratchet["binary_sha256"], r"^[a-f0-9]{64}$")
        prior = {item["generation_sha256"] for entry in previous["attempts"]
                 for tag, item in entry["events"] if tag == "SCORE" and "generation_sha256" in item}
        for attempt in (ratchet, confirmation, strict):
            grade = attempt["outcome"]
            self.assertTrue(grade["verified_reuse"] and grade["offline_success"])
            self.assertTrue(grade["first"]["approved"])
            for turn in (grade["first"], grade["repeat"]):
                self.assertEqual((turn["model_requests"], turn["blocked"]), (0, 0))
                self.assertEqual((turn["successful"], turn["actions"]), (2, 2))
                self.assertTrue(turn["files"] and turn["exact"] and turn["answered"])
                self.assertFalse(turn["wrong_answer"])
            first, repeat = [data for tag, data in attempt["events"] if tag == "SCORE"]
            self.assertEqual([first["text"], repeat["text"]], ["312 hours", "24 hours"])
            identity = first["generation_sha256"]
            self.assertNotIn(identity, prior)
            prior.add(identity)
            self.assertEqual(identity, repeat["generation_sha256"])
            if attempt is not ratchet:
                self.assertTrue(grade["receipt_matches_installation"])
                self.assertEqual(repeat["binding"]["receipt"], identity)
            else:
                self.assertNotIn("receipt_matches_installation", grade)
                self.assertNotIn("receipt", repeat["binding"])

    def test_reference_deadline_has_no_grade_or_second_turn(self):
        attempt = read(docs / "booking-repeat.json")["attempts"][1]
        grade = evaluate(lines(attempt))
        self.assertEqual(grade["unattempted"], "first_timeout")
        self.assertEqual(grade["first"]["status"], "timeout")
        self.assertEqual(grade["first"]["limit_seconds"], 1800)
        self.assertEqual(grade["first"]["model_requests"], 6)
        self.assertIsNone(grade["first"]["actions"])
        self.assertIsNone(grade["first"]["successful"])
        self.assertNotIn("answered", grade["first"])
        for field in ("repeat", "offline_success", "verified_reuse", "receipt_matches_installation"):
            self.assertNotIn(field, grade)
        partial, = [item for tag, item in attempt["events"] if tag == "PARTIAL"]
        self.assertTrue(files_ok("booking", False, partial["snapshot"]))
        self.assertIsNone(partial["trace"])

    def test_replication_regressions(self):
        current = read(docs / "booking-repeat.json")
        driver = current["attempts"][0]
        record = read(docs / "booking-repeat-regressions.json")
        self.assertEqual(record["revision"], driver["driver"])
        self.assertEqual(record["engine_sha256"], driver["binary_sha256"])
        self.assertEqual(record["model_sha256"], current["model_sha256"])
        self.check_file_regressions(record)

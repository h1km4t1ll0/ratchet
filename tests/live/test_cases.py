"""Offline checks for the live experiment's independent success criteria."""

import tempfile
import unittest
from pathlib import Path

from cases import cases, files, grade, seed


class Grading(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "task"
        seed(self.root)

    def test_exact_answers(self):
        answers = {"invoice": "3537", "incident": "JET-7K4", "returns": "R19,R36"}
        self.assertEqual(set(cases), set(answers) | {"handoff"})
        for case, answer in answers.items():
            self.assertTrue(grade(case, answer + "\n", self.root))
            self.assertFalse(grade(case, "Result " + answer, self.root))
        self.assertFalse(grade("returns", "R36,R19", self.root))
        self.assertGreater(files()["service.log"].index("INC-2049"), 65536)

    def test_changed_fixtures_do_not_accept_original_answers(self):
        changed = self.root.parent / "changed"
        seed(changed, True)
        for case, before, after in [
            ("invoice", "3537", "2803"),
            ("incident", "JET-7K4", "DELTA-92"),
            ("returns", "R19,R36", "S20,S23"),
        ]:
            self.assertTrue(grade(case, after, changed, True))
            self.assertFalse(grade(case, before, changed, True))
        (changed / "contact.txt").write_text("alex@example.net")
        self.assertTrue(grade("handoff", "Saved", changed, True))

    def test_file_required_even_after_confirmation(self):
        target = self.root / "contact.txt"
        self.assertFalse(grade("handoff", "Saved", self.root))
        target.write_text("tariq@example.org")
        self.assertFalse(grade("handoff", "Saved", self.root))
        target.write_text("priya@example.org\n")
        self.assertTrue(grade("handoff", "Saved", self.root))
        self.assertFalse(grade("invoice", "3537", self.root))
        (self.root / "policy.txt").write_text("changed")
        self.assertFalse(grade("handoff", "Saved", self.root))

    def test_links_and_directories_rejected(self):
        target = self.root / "contact.txt"
        external = self.root.parent / "other"
        external.write_text("priya@example.org")
        target.symlink_to(external)
        self.assertFalse(grade("handoff", "Saved", self.root))
        target.unlink()
        target.mkdir()
        self.assertFalse(grade("handoff", "Saved", self.root))

    def test_inputs_protected(self):
        original = self.root / "orders.csv"
        original.write_text("user change")
        with self.assertRaises(ValueError):
            seed(self.root)
        self.assertEqual(original.read_text(), "user change")
        self.assertFalse(grade("invoice", "3537", self.root))

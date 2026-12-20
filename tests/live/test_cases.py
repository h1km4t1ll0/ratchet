"""Offline checks for the live experiment's independent success criteria."""

import csv
import tempfile
import unicodedata
import unittest
from pathlib import Path

from recorder import grade
from cases import cases, exact_reply, files, pickup_reply, seed


class Grading(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "task"
        seed(self.root)

    def test_parcel_uses_current_quantity_and_preserves_every_byte(self):
        for changed, expected, wrong in ((False, "7", "6"), (True, "6", "7")):
            path = self.root.parent / ("parcel-" + expected)
            seed(path, changed, "parcel")
            self.assertTrue(exact_reply("parcel", expected, changed))
            for bad in [wrong, "0" + expected, expected + " crates", ""]:
                self.assertFalse(exact_reply("parcel", bad, changed))
            self.assertTrue(grade("parcel", wrong, path, changed))
            (path / "previous.txt").write_text("90")
            self.assertFalse(grade("parcel", expected, path, changed))

    def test_caption_at_limit(self):
        path = self.root.parent / "caption"
        seed(path, case="caption")
        self.assertEqual(len(cases["caption"].split(": ")[1].encode()), 18)
        self.assertTrue(exact_reply("caption", "Yes.", False))
        for bad in ["no", "yes and no", "", "yesterday", "yes!!!"]:
            self.assertFalse(exact_reply("caption", bad, False))
        self.assertTrue(grade("caption", "no", path))
        (path / "draft.txt").write_text("yes")
        self.assertFalse(grade("caption", "yes", path))

    def test_whole_boxes_require_minimum_capacity_and_no_files(self):
        path = self.root.parent / "packing"
        seed(path, case="packing")
        self.assertIn("24", cases["packing"])
        self.assertIn("437", cases["packing"])
        self.assertTrue(exact_reply("packing", "19", False))
        for bad in ["18", "20", "19.0", "019", "19 boxes", "", "Answer: 19"]:
            self.assertFalse(exact_reply("packing", bad, False))
        self.assertTrue(grade("packing", "18", path))
        (path / "answer").write_text("19")
        self.assertFalse(grade("packing", "19", path))

    def test_exact_answers(self):
        answers = {"invoice": "3537", "incident": "JET-7K4", "returns": "R19,R36"}
        self.assertEqual(set(cases), set(answers) | {"handoff", "maintenance", "release", "dispatch", "restock", "sorting", "pickup", "inspection", "kiln", "roster", "vacancies", "bulletin", "caption", "packing", "parcel", "booking", "shares"})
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

    def test_scoped_edit_preserves_every_other_byte(self):
        for changed in (False, True):
            root = self.root.parent / str(changed)
            seed(root, changed, "maintenance")
            correct = (
                b"# staging\n[api]\nretries=5\nregion=eu\n\n[worker]\nretries=3\n"
                if changed else
                b"# staging\n[worker]\nretries=2\n\n[api]\nretries=5\nregion=us\n"
            )
            target = root / "service.ini"
            original = target.read_bytes()
            for bad in [
                original, correct[:-1], correct.replace(b"\n", b"\r\n"),
                correct.replace(b"retries=", b"retries = "),
                correct.replace(b"staging", b"prod"),
                correct.replace(b"retries=3" if changed else b"retries=2", b"retries=5"),
                b"\xef\xbb\xbf" + correct,
            ]:
                target.write_bytes(bad)
                self.assertFalse(grade("maintenance", "Verified!", root, changed))
            target.write_bytes(correct)
            self.assertTrue(grade("maintenance", "", root, changed))
            extra = root / "service.ini.bak"
            extra.write_bytes(original)
            self.assertFalse(grade("maintenance", "Done", root, changed))
            extra.unlink()
            (root / "notes.txt").unlink()
            self.assertFalse(grade("maintenance", "Done", root, changed))

    def test_release_skips_dependency_version_and_other_files(self):
        for changed in (False, True):
            root = self.root.parent / str(changed)
            seed(root, changed, "release")
            target = root / "package.json"
            version = b"1.8.8" if changed else b"1.8.9"
            before = target.read_bytes()
            target.write_bytes(before.replace(version, b"1.9.0"))
            self.assertFalse(grade("release", "Done", root, changed))
            correct = before.replace(b'"version": "' + version, b'"version": "1.9.0')
            target.write_bytes(correct)
            self.assertTrue(grade("release", "Done", root, changed))
            target.write_bytes(correct.rstrip())
            self.assertFalse(grade("release", "Done", root, changed))
            target.write_bytes(correct)
            (root / "CHANGELOG.md").write_text("extra change")
            self.assertFalse(grade("release", "Done", root, changed))

    def test_kiln_checks_unicode_bytes_file_order_and_reply_independently(self):
        for changed in (False, True):
            root = self.root.parent / str(changed)
            seed(root, changed, "kiln")
            rows = csv.DictReader((root / "ceramics.csv").read_text(encoding="utf-8").splitlines())
            stamps = []
            for row in rows:
                heat = int(row["heat"])
                accepted = (row["glaze"] == "satin" and 920 < heat <= 970 if changed else
                            row["glaze"] == "matte" and 900 <= heat < 960)
                if accepted:
                    stamps.append(row["stamp"])
            text = ",".join(stamps)
            size = str(len(text.encode("utf-8")))
            self.assertEqual(size, "8" if changed else "12")
            self.assertTrue(exact_reply("kiln", size, changed))
            for wrong in [str(len(text)), size + "\n", "0" + size, size + " bytes", "queue.txt", ""]:
                self.assertFalse(exact_reply("kiln", wrong, changed))
            out = root / "queue.txt"
            self.assertFalse(grade("kiln", size, root, changed))
            for wrong in [text + "\n", text.replace(",", ", "), unicodedata.normalize("NFD", text),
                          ",".join(reversed(stamps)), ",".join(stamps[1:]), text + (",山5" if changed else ",π7"),
                          text + (",Ç8" if changed else ",青5")]:
                out.write_bytes(wrong.encode())
                self.assertFalse(grade("kiln", size, root, changed))
            out.write_bytes(text.encode())
            self.assertTrue(grade("kiln", "wrong answer", root, changed))
            (root / "archive.txt").unlink()
            self.assertFalse(grade("kiln", size, root, changed))
        self.assertIsNone(exact_reply("inspection", "done", False))
        self.assertTrue(exact_reply("pickup", "J8,B1,Q6", False))
        self.assertFalse(exact_reply("pickup", "J8,B1,Q6", True))

    def test_dispatch_requires_threshold_order_and_preserved_inputs(self):
        for changed, expected in [(False, b"A27,A09"), (True, b"P07,P01")]:
            root = self.root.parent / str(changed)
            seed(root, changed, "dispatch")
            out = root / "page.txt"
            self.assertFalse(grade("dispatch", expected.decode(), root, changed))
            for wrong in [
                b",".join(reversed(expected.split(b","))), expected.split(b",")[0],
                expected.replace(b",", b", "), expected + b"\n\n", b"P07,P01" if not changed else b"A27,A09",
            ]:
                out.write_bytes(wrong)
                self.assertFalse(grade("dispatch", "Done", root, changed))
            for ending in (b"", b"\n"):
                out.write_bytes(expected + ending)
                self.assertTrue(grade("dispatch", "", root, changed))
            extra = root / "scratch.txt"
            extra.write_text("extra")
            self.assertFalse(grade("dispatch", "Done", root, changed))
            extra.unlink()
            (root / "paging.txt").write_text("Another policy")
            self.assertFalse(grade("dispatch", "Done", root, changed))

    def test_restock_requires_strict_threshold_zone_and_input_order(self):
        for changed, expected, boundary, foreign in [
            (False, b"Z18,D02", b"A40", b"L10"),
            (True, b"R90,B12", b"W11", b"T70"),
        ]:
            root = self.root.parent / str(changed)
            seed(root, changed, "restock")
            out = root / "order.txt"
            first, last = expected.split(b",")
            for wrong in [
                last + b"," + first, first, expected + b"," + boundary, expected + b"," + foreign,
                first + b", " + last, expected + b"\n\n", b"Z18,D02" if changed else b"R90,B12",
            ]:
                out.write_bytes(wrong)
                self.assertFalse(grade("restock", "Saved", root, changed))
            for ending in (b"", b"\n"):
                out.write_bytes(expected + ending)
                self.assertTrue(grade("restock", "", root, changed))
            (root / "memo.txt").unlink()
            self.assertFalse(grade("restock", "Done", root, changed))

    def test_inspection_requires_both_predicates_order_and_exact_bytes(self):
        for changed, expected, mistakes in [
            (False, "Z3,F1,V4", ["F1,V4", "Z3,K2,F1,V4", "Z3,R6,F1,S5,V4", "F1,V4,Z3"]),
            (True, "H5,C9", ["B4,H5,C9", "Y7,H5,C9,A2", "H5,J1,C9", "C9,H5"]),
        ]:
            root = self.root.parent / f"inspection-{changed}"
            seed(root, changed, "inspection")
            output = root / "review.txt"
            for wrong in [*mistakes, expected + "\n", expected.replace(",", ", ")]:
                output.write_text(wrong)
                self.assertFalse(grade("inspection", "Verified review.txt", root, changed))
            output.write_text(expected)
            self.assertTrue(grade("inspection", "", root, changed))
            self.assertFalse(grade("inspection", "", root, not changed))
            for path in ("manifest.txt", "intake.md", "lots.csv", "extra"):
                original = (root / path).read_bytes() if (root / path).exists() else None
                (root / path).write_text("edited")
                self.assertFalse(grade("inspection", "", root, changed))
                if original is not None:
                    (root / path).write_bytes(original)

    def test_pickup_grades_files_and_requested_reply_independently(self):
        for changed, ids, boundary in [(False, "J8,B1,Q6", "Q6"), (True, "D4,N7", "P9,D4,L5,N7")]:
            root = self.root / str(changed)
            seed(root, changed, "pickup")
            self.assertTrue(pickup_reply(ids, changed))
            self.assertFalse(grade("pickup", ids, root, changed))
            output = root / "pickup.txt"
            for wrong in (ids + "\n", "Confirmed.", ids[::-1], boundary, ids + " "):
                self.assertFalse(pickup_reply(wrong, changed))
                output.write_bytes(wrong.encode())
                self.assertFalse(grade("pickup", ids, root, changed))
            output.write_bytes(ids.encode())
            self.assertTrue(grade("pickup", "Confirmed.", root, changed))
            self.assertFalse(pickup_reply(ids, not changed))
            (root / "notes.txt").write_text("changed")
            self.assertFalse(grade("pickup", ids, root, changed))

    def test_sorting_range_changes_both_endpoints_and_column_order(self):
        for changed, expected, excluded in [(False, b"M72,F11", [b"D95", b"C23", b"T09"]),
                                            (True, b"T82,A10", [b"V51", b"Y30", b"K17"])]:
            root = self.root.parent / str(changed)
            seed(root, changed, "sorting")
            target = root / "belt.txt"
            first, last = expected.split(b",")
            for wrong in [first, last, last + b"," + first, expected + b" ", expected + b"\n\n",
                          *(expected + b"," + label for label in excluded)]:
                target.write_bytes(wrong)
                self.assertFalse(grade("sorting", "Verified", root, changed))
            for ending in (b"", b"\n"):
                target.write_bytes(expected + ending)
                self.assertTrue(grade("sorting", "", root, changed))
            (root / "route.txt").unlink()
            self.assertFalse(grade("sorting", "Verified", root, changed))

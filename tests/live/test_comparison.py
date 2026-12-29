"""Check the frozen comparison against the real workspace seeder, offline."""

from hashlib import sha256
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cases import cases, seed, workspace
import comparison


class Comparison(unittest.TestCase):
    def test_every_planned_file_matches_the_fresh_workspace(self):
        rows = comparison.plan()
        self.assertEqual(len(rows), 30)
        self.assertEqual(len({row["prompt"] for row in rows}), 15)
        self.assertEqual(sum(row["access"] == "read" for row in rows), 12)
        self.assertEqual(len({comparison.digest(r["inputs_sha256"]) for r in rows}), 22)
        with tempfile.TemporaryDirectory() as work:
            for index, row in enumerate(rows):
                root = Path(work) / str(index)
                seed(root, row["changed"], row["case"])
                self.assertEqual(row["inputs_sha256"], {
                    entry.name: sha256(entry.read_bytes()).hexdigest() for entry in root.iterdir()
                })

    def test_each_agent_goes_first_once_per_task(self):
        rows = comparison.plan()
        selected = set(cases) - {"caption", "packing", "parcel", "booking", "shares"}
        self.assertEqual({row["case"] for row in rows}, selected)
        for task in selected:
            a, b = [row for row in rows if row["case"] == task]
            self.assertEqual((a["changed"], b["changed"]), (False, True))
            self.assertEqual(a["prompt"], b["prompt"])
            self.assertNotEqual(a["inputs_sha256"], b["inputs_sha256"])
            self.assertCountEqual(a["order"], ["ratchet", "reference"])
            self.assertEqual(a["order"], b["order"][::-1])

    def test_changed_prompt_or_bytes_cannot_keep_the_plan_identity(self):
        with patch.dict(cases, invoice=cases["invoice"] + " "):
            with self.assertRaisesRegex(ValueError, "changed"):
                comparison.plan()

        def extra_byte(task, changed):
            return {k: v + "\n" for k, v in workspace(task, changed).items()}

        with patch.object(comparison, "workspace", side_effect=extra_byte):
            with self.assertRaisesRegex(ValueError, "changed"):
                comparison.plan()

    def test_repeated_inputs_and_different_access_are_rejected(self):
        with patch.object(comparison, "workspace", side_effect=lambda task, _: workspace(task)):
            with self.assertRaisesRegex(ValueError, "distinct"):
                comparison.plan()
        with patch.object(comparison, "writable", return_value=True):
            with self.assertRaisesRegex(ValueError, "changed"):
                comparison.plan()

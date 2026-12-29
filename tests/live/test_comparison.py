"""Check the frozen comparison against the real workspace seeder, offline."""

from hashlib import sha256
from pathlib import Path
from shutil import copyfile
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from cases import cases, seed, workspace
import comparison


class Comparison(unittest.TestCase):
    def test_trial_links_every_agent_and_variant_to_the_frozen_order(self):
        for pair, row in enumerate(comparison.plan(), 1):
            for order, agent in enumerate(row["order"], 1):
                variant = "--changed" if row["changed"] else ""
                self.assertEqual(comparison.trial(agent, row["case"], variant), {
                    "plan_sha256": comparison.PLAN_SHA256, "pair": pair, "order": order,
                    "case": row["case"], "changed": row["changed"], "agent": agent,
                    "call_limit": 6, "limit_seconds": 600,
                })
        for args in (("x", "invoice", ""), ("ratchet", "invoice", True),
                     ("ratchet", "booking", ""), ("reference", "parcel", "--changed")):
            with self.assertRaises(ValueError):
                comparison.trial(*args)

    def test_matched_input_rejected_before_provider_or_checkout(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        suite = Path(work.name) / "tests" / "live"
        suite.mkdir(parents=True)
        for name in ("run.sh", "comparison.py", "cases.py", "booking.py", "shares.py"):
            copyfile(Path(__file__).with_name(name), suite / name)
        script = suite / "run.sh"
        for agent in ("ratchet", "reference"):
            for args in ([], ["invoice", "incident"], ["parcel"], ["--changed", "shares"]):
                # The invalid inputs must fail before installation or model checks.
                result = subprocess.run(["sh", script, agent, "--matched", *args],
                                        capture_output=True, timeout=5, text=True)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertNotIn("TRIAL", result.stderr)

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

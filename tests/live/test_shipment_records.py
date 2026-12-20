"""Recompute the aggregate from archived, redacted live events."""

import json
from pathlib import Path
import unittest

from cases import cases
from exact import turns
from regress import same, unique


class Shipment(unittest.TestCase):
    def test_recorded_turns(self):
        root = Path(__file__).resolve().parents[2]
        data = json.loads((root / "docs/shipment-runs.json").read_text(encoding="utf-8"), object_pairs_hook=unique)
        reference = json.loads((root / "tests/live/reference.json").read_text())["revision"]
        self.assertEqual(data["request"], cases["parcel"])
        self.assertEqual(data["model"], "Qwen3.5-0.8B")
        self.assertEqual(data["model_sha256"], "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517")
        rows = data["attempts"]
        self.assertEqual([r["label"] for r in rows], ["base", "reference", "fixed", "changed"])
        for row in rows:
            name = row["label"]
            agent = "reference" if name.startswith("reference") else "ratchet"
            self.assertRegex(row["revision"], r"^[a-f0-9]{40}$")
            if agent == "reference":
                self.assertEqual(row["revision"], reference)
                self.assertRegex(row["driver_revision"], r"^[a-f0-9]{40}$")
            else:
                self.assertRegex(row["engine_sha256"], r"^[a-f0-9]{64}$")
            begin = "BEGIN " + agent + " parcel" + (" --changed" if name.endswith("changed") else "")
            events = [tag + " " + json.dumps(body) for tag, body in row["events"]]
            result, = turns([begin, *events])
            self.assertTrue(same(result, row["summary"]))
            if result["status"] == "timeout":
                self.assertNotIn("exact", result)
                continue
            self.assertTrue(result["files"])
            if name in ("fixed", "changed"):
                self.assertEqual(result["status"], "pass")
                self.assertEqual(result["model_requests"], 0)
                self.assertEqual(row["events"][-1][1]["actions"], ["read", "preview_tool"])
                self.assertEqual(result["successful"], 2)

        base, limit, first, second = rows[:4]
        self.assertTrue(base["summary"]["wrong_answer"])
        self.assertTrue(base["summary"]["evidence"])
        self.assertEqual(base["summary"]["model_requests"], 2)
        self.assertEqual(limit["summary"]["reason"], "round_limit")
        self.assertFalse(limit["summary"]["answered"])
        self.assertEqual(limit["summary"]["successful"], 0)
        self.assertNotEqual(base["engine_sha256"], first["engine_sha256"])
        self.assertEqual(first["engine_sha256"], second["engine_sha256"])
        self.assertEqual(first["revision"], second["revision"])
        self.assertEqual([r["events"][-1][1]["text"] for r in (first, second)], ["7", "6"])

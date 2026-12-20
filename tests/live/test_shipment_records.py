"""Recompute the aggregate from archived, redacted live events."""

import json
from pathlib import Path

from cases import cases
from record_checks import RecordChecks
from exact import turns
from regress import same, unique


class Shipment(RecordChecks):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[2]
        cls.records = json.loads((root / "docs/shipment-runs.json").read_text(encoding="utf-8"), object_pairs_hook=unique)

    def test_recorded_turns(self):
        data = self.records
        root = Path(__file__).resolve().parents[2]
        reference = json.loads((root / "tests/live/reference.json").read_text())["revision"]
        self.assertEqual(data["request"], cases["parcel"])
        self.assertEqual(data["model"], "Qwen3.5-0.8B")
        self.assertEqual(data["model_sha256"], "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517")
        rows = data["attempts"]
        self.assertEqual([r["label"] for r in rows], ["base", "reference", "fixed", "changed", "base-changed", "reference-changed"])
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
        alternate, rerun = rows[4:]
        self.assertEqual(alternate["engine_sha256"], base["engine_sha256"])
        self.assertEqual(alternate["revision"], base["revision"])
        self.assertTrue(alternate["summary"]["wrong_answer"])
        self.assertTrue(alternate["summary"]["evidence"])
        self.assertEqual(alternate["summary"]["model_requests"], 2)
        self.assertEqual(rerun["summary"]["reason"], "round_limit")
        self.assertFalse(rerun["summary"]["answered"])
        self.assertEqual(rerun["summary"]["successful"], 0)
        self.assertEqual(rerun["summary"]["model_requests"], 7)

    def test_file_regressions(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "shipment-regressions.json"
        record = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)
        self.assertEqual(record["base"], "tests/live/regress.py")
        self.assertEqual(record["model_sha256"], self.records["model_sha256"])
        self.assertEqual(record["revision"], "8a71fadd1f3ef00a2c286dcf8c5f434edcfa0f56")
        self.assertEqual(record["engine_sha256"], "9a503c090015817042254bb4ee3a72087564b640fc34d7a5740952034330a49b")
        self.check_file_regressions(record)
        self.assertAlmostEqual(sum(t["delta"]["seconds"] for t in record["tasks"]), 176.58)

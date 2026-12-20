"""Regrade recorded workspaces without a model or network."""

from collections import Counter
import json
from pathlib import Path
import tempfile

from cases import cases, outputs, pickup_reply, seed
from evidence import supported
from record_checks import RecordChecks, hashes


class PickupResults(RecordChecks):
    def test_pickup_runs(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "pickup-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(data["fixture_revision"], data["baseline"]["revision"])
        for name in ("baseline", "trial", "final"):
            run = data[name]
            names = ["dispatch", "pickup"]
            if name == "final":
                names.extend([*self.records["requests"], "restock", "sorting"])
            self.check_new_run(run, names)
            for row in run["tasks"]:
                case = row["case"]
                with self.subTest(run=name, case=case, changed=row["changed"]):
                    for flag in ("ok", "trace_ok", "answered"):
                        self.assertIs(row[flag], True)
                    if case not in {"pickup", "dispatch", "restock", "sorting"}:
                        self.assertIsNone(row["receipt"])
                        continue
                    target, = outputs(case)
                    saved = row["changes"][target]
                    self.assertEqual(row["receipt"], {"path": target, "bytes": len(saved.encode())})
                    self.assertEqual(row["actions"][-3:], ["select_csv", "write", "read"])
                    self.assertTrue(all(event["success"] for event in row["trace"]))
                    if case == "pickup":
                        self.assertTrue(pickup_reply(row["text"], row["changed"]))
                    elif name == "baseline":
                        self.assertEqual(row["text"], saved)
                    elif name == "trial":
                        self.assertIn(target, row["text"])
                        self.assertIn("I have not saved it", row["text"])
                    else:
                        self.assertIn(target, row["text"])
                        self.assertNotIn("not saved", row["text"])
                        if case == "dispatch":
                            self.assertEqual(row["text"], "page.txt created successfully.")
                        else:
                            self.assertIn("verified successfully", row["text"])

    def test_pickup_ouroboros(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "pickup-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["ouroboros"]
        self.assertEqual(result["revision"], "6c21473b74007d93dcd2b13f58215c66f116f217")
        self.assertEqual(result["request"], cases["pickup"])
        self.assertEqual([r["changed"] for r in result["attempts"]], [False, True])
        for attempt in result["attempts"]:
            self.assertTrue(attempt["requests_seen"])
            changed = attempt["changed"]
            if not changed:
                self.assertEqual(attempt["status"], "timeout")
                self.assertEqual(len(attempt["requests_seen"]), 5)
                self.assertEqual(attempt["partial"]["trace"], [
                    {"tool": "compact_context", "path": None, "success": True}
                ] * 4)
                self.assertFalse(attempt["partial"]["trace_ok"])
                self.assertEqual(attempt["partial"]["snapshot"]["changes"], {})
            else:
                interruption = attempt["interruption"]
                self.assertEqual(interruption["requests_before_disconnect"], 3)
                self.assertGreater(interruption["refused_connections"], 0)
                observed = interruption["observed"]
                self.assertEqual(observed["trace"], [
                    {"tool": "compact_context", "path": None, "success": True}
                ] * 2)
                self.assertFalse(observed["trace_ok"])
                self.assertNotIn("ok", observed)
                self.assertEqual(observed["snapshot"]["changes"], {})
                with tempfile.TemporaryDirectory() as name:
                    root = Path(name)
                    seed(root, changed, "pickup")
                    for key in ("inputs_sha256", "files_sha256"):
                        self.assertEqual(observed["snapshot"][key], hashes(root))
                self.assertEqual(attempt["status"], "interrupted")
                self.assertEqual(len(attempt["requests_seen"]), 3)
                self.assertNotIn("result", attempt)
                row = attempt["diagnostic"]
                self.assertEqual(row["reason"], "provider_unavailable")
                self.assertEqual(row["trace"], observed["trace"])
                self.assertEqual(row["snapshot"], observed["snapshot"])
                self.assertFalse(row["ok"] or row["trace_ok"])
                self.assertEqual((row["case"], row["changed"]), ("pickup", changed))
                self.assertIs(supported("pickup", row["trace"]), row["trace_ok"])
                self.assertEqual(dict(Counter(e["tool"] for e in row["trace"] or [])), row["actions"])
                self.assertGreater(row["seconds"], 0)
                self.check_saved_files([{**row, **row["snapshot"]}])
                continue
            self.assertEqual(attempt["status"], "timeout")
            self.assertEqual(attempt["limit_seconds"], 1800)
            self.assertNotIn("result", attempt)
            self.assertNotIn("ok", attempt)
            row = attempt["partial"]
            self.assertNotIn("ok", row)
            self.assertEqual((row["case"], row["changed"]), ("pickup", changed))
            self.assertIs(supported("pickup", row["trace"]), row["trace_ok"])
            snap = row["snapshot"]
            with tempfile.TemporaryDirectory() as name:
                root = Path(name)
                seed(root, changed, "pickup")
                self.assertEqual(snap["inputs_sha256"], hashes(root))
                for file, content in snap["changes"].items():
                    self.assertIn(file, outputs("pickup"))
                    (root / file).write_bytes(content.encode())
                self.assertEqual(snap["files_sha256"], hashes(root))

    def test_uninterrupted_pickup_retry(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "inspection-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["ouroboros"]
        self.assertEqual(result["revision"], "6c21473b74007d93dcd2b13f58215c66f116f217")
        self.assertEqual(result["requests"]["pickup"], cases["pickup"])
        retries = [a for a in result["attempts"] if a["case"] == "pickup"]
        retry, = retries
        self.assertTrue(retry["changed"])
        self.assertEqual(len(retry["requests_seen"]), 6)
        self.assertEqual(retry["status"], "timeout")
        self.assertEqual(retry["limit_seconds"], 1800)
        self.assertNotIn("result", retry)
        self.assertNotIn("ok", retry)
        row = retry["partial"]
        self.assertNotIn("ok", row)
        self.assertNotIn("answered", row)
        self.assertEqual((row["case"], row["changed"]), ("pickup", True))
        self.assertEqual(row["trace"], [
            {"tool": "compact_context", "path": None, "success": number == 0} for number in range(5)
        ])
        self.assertIs(supported("pickup", row["trace"]), row["trace_ok"])
        self.assertFalse(row["trace_ok"])
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            seed(root, True, "pickup")
            self.assertEqual(row["snapshot"], {
                "inputs_sha256": hashes(root), "files_sha256": hashes(root), "changes": {},
            })

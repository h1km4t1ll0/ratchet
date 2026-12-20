"""Regrade recorded workspaces without a model or network."""

from collections import Counter
import hashlib
import json
from pathlib import Path
import tempfile

from cases import cases, outputs, seed
from evidence import supported
from record_checks import RecordChecks, hashes


class TableResults(RecordChecks):
    def test_restock_measurements(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "restock-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertRegex(data["fixture_revision"], r"^[0-9a-f]{40}$")
        self.assertRegex(data["model_sha256"], r"^[0-9a-f]{64}$")
        self.check_new_run(data["baseline"], ["restock"])
        for row in data["baseline"]["tasks"]:
            self.assertEqual(row["changes"], {})
            self.assertEqual(row["actions"], ["read", "read", "select_csv"])
            self.assertIs(row["trace"][-1]["success"], False)
            self.assertFalse(row["ok"] or row["trace_ok"] or row["answered"])
        self.check_new_run(data["diagnostic"], ["restock"])
        for key in ("binary_sha256", "revision"):
            self.assertEqual(data["diagnostic"][key], data["baseline"][key])
        for row in data["diagnostic"]["tasks"]:
            self.assertEqual(row["changes"], {})
            self.assertFalse(row["ok"] or row["trace_ok"] or row["answered"])
            self.assertEqual(len(row["queries"]), 1)
            self.assertEqual(row["queries"][0]["column"], "sku")
            self.assertIn("units <", row["queries"][0]["filter"])
            self.assertIn("Expected column=value", row["queries"][0]["error"])
        self.check_new_run(data["attempt"], [*self.records["requests"], "dispatch", "restock"])
        for row in data["attempt"]["tasks"]:
            with self.subTest(case=row["case"], changed=row["changed"]):
                self.assertTrue(row["ok"] and row["trace_ok"])
                self.assertIs(row["answered"], row["case"] != "dispatch")
        self.check_new_run(data["confirmation"], [*self.records["requests"], "dispatch", "restock"])
        self.check_new_run(data["repeat"], ["release"])
        for field in ("revision", "binary_sha256"):
            self.assertEqual(data["confirmation"][field], data["repeat"][field])
        for row in data["confirmation"]["tasks"] + data["repeat"]["tasks"]:
            failed = row["case"] == "release" and row["changed"]
            for key in ("ok", "trace_ok", "answered"):
                self.assertIs(row[key], not failed)
            if failed:
                self.assertEqual(row["actions"][1:3], ["sum_csv", "select_csv"])
                self.assertEqual(row["changes"], {})
        self.check_new_run(data["hints"], [*self.records["requests"], "dispatch", "restock"])
        self.assertEqual(data["hints"]["revision"], data["confirmation"]["revision"])
        self.assertEqual(
            hashlib.sha256(data["hints"]["source_patch"].encode()).hexdigest(),
            data["hints"]["source_patch_sha256"],
        )
        for row in data["hints"]["tasks"]:
            incomplete = row["case"] == "release" and not row["changed"]
            self.assertTrue(row["ok"])
            self.assertIs(row["trace_ok"], not incomplete)
            stopped = row["case"] in ("release", "dispatch") and not row["changed"]
            self.assertIs(row["answered"], not stopped)
            if incomplete:
                self.assertEqual(row["actions"], ["read", "sum_csv", "select_csv", "write", "edit"])
                self.assertTrue(row["trace"][-1]["success"])
        self.check_new_run(data["final"], [*self.records["requests"], "dispatch", "restock"])
        calls = [event for row in data["final"]["tasks"] for event in row["trace"]]
        self.assertEqual(len(calls), 51)
        self.assertTrue(all(event["success"] is True for event in calls))
        for row in data["final"]["tasks"]:
            with self.subTest(case=row["case"], changed=row["changed"]):
                self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
                if row["case"] == "release":
                    self.assertEqual(row["actions"], ["read", "edit", "read"])
                    self.assertTrue(all(call["success"] is True for call in row["trace"]))
                if row["case"] in ("restock", "dispatch"):
                    self.assertEqual(row["actions"], ["read", "read", "select_csv", "write", "read"])
                    self.assertTrue(all(call["success"] is True for call in row["trace"]))

    def test_restock_reference_evidence(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "restock-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["reference"]
        self.assertRegex(result["revision"], r"^[0-9a-f]{40}$")
        self.assertEqual(result["request"], cases["restock"])
        self.assertEqual([r["changed"] for r in result["attempts"]], [False, True])
        for attempt in result["attempts"]:
            changed = attempt["changed"]
            self.assertTrue(attempt["requests_seen"])
            if attempt["status"] == "scored":
                self.assertNotIn("partial", attempt)
                row = attempt["result"]
                self.assertEqual((row["case"], row["changed"]), ("restock", changed))
                self.assertIs(supported("restock", row["trace"]), row["trace_ok"])
                self.assertEqual(dict(Counter(e["tool"] for e in row["trace"])), row["actions"])
                self.assertGreater(row["seconds"], 0)
                self.assertEqual(row["reason"], "round_limit")
                self.assertEqual(row["actions"], {"compact_context": 6})
                self.assertEqual([e["success"] for e in row["trace"]], [True] + [False] * 5)
                self.assertFalse(row["ok"] or row["trace_ok"])
                self.check_saved_files([{**row, **row["snapshot"]}])
                continue
            self.assertEqual(attempt["status"], "timeout")
            self.assertEqual(attempt["limit_seconds"], 1800)
            self.assertNotIn("result", attempt)
            self.assertNotIn("ok", attempt)
            observed = attempt["partial"]
            self.assertNotIn("ok", observed)
            self.assertEqual((observed["case"], observed["changed"]), ("restock", changed))
            self.assertIs(supported("restock", observed["trace"]), observed["trace_ok"])
            self.assertEqual([e["tool"] for e in observed["trace"]], ["compact_context"] * 4)
            self.assertTrue(all(e["success"] is True for e in observed["trace"]))
            snap = observed["snapshot"]
            self.assertEqual(snap["changes"], {})
            with tempfile.TemporaryDirectory() as name:
                root = Path(name)
                seed(root, changed, "restock")
                self.assertEqual(snap["inputs_sha256"], hashes(root))
                for file, content in snap["changes"].items():
                    self.assertIn(file, outputs("restock"))
                    (root / file).write_bytes(content.encode())
                self.assertEqual(snap["files_sha256"], hashes(root))

    def test_sorting_baselines(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "sorting-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(data["fixture_revision"], data["baseline"]["revision"])
        for name in ("baseline", "diagnostic"):
            run = data[name]
            self.check_new_run(run, ["dispatch", "sorting"] if name == "baseline" else ["sorting"])
            for row in run["tasks"]:
                self.assertIsNone(row["receipt"])
        self.assertEqual(data["baseline"]["binary_sha256"], data["diagnostic"]["binary_sha256"])
        self.assertEqual(data["baseline"]["revision"], data["diagnostic"]["revision"])
        for row in data["diagnostic"]["tasks"]:
            self.assertEqual(len(row["queries"]), row["actions"].count("select_csv"))
            query, = row["queries"]
            self.assertEqual(query["column"], "label")
            if row["changed"]:
                self.assertEqual(query["filter"], "451,450,200,201,199")
                self.assertEqual(query["result"], "0 rows matched.")
                self.assertFalse(row["changes"])
            else:
                self.assertEqual(query["filter"], "grams >= 500 AND grams <= 900")
                self.assertEqual(query["result"], row["changes"]["belt.txt"])
        for case in ("dispatch", "sorting"):
            pair = [r for r in data["baseline"]["tasks"] if r["case"] == case]
            self.assertEqual([r["changed"] for r in pair], [False, True])
            self.assertEqual([r["ok"] for r in pair], [case == "dispatch"] * 2)
            for k in ("trace_ok", "answered"):
                self.assertEqual([r[k] for r in pair], [True, case == "dispatch"])
        self.check_new_run(data["interval_only"], ["sorting"])
        original, changed = data["interval_only"]["tasks"]
        self.assertFalse(original["ok"])
        self.assertTrue(changed["ok"])
        self.assertEqual(original["changes"], {"belt.txt": "899,500"})
        self.assertEqual(changed["changes"], {"belt.txt": "T82,A10"})
        for row in (original, changed):
            self.assertTrue(row["trace_ok"] and row["answered"])
            self.assertEqual(row["receipt"], {"path": "belt.txt", "bytes": 7})

    def test_sorting_projection(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "sorting-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.check_new_run(data["final"], [*self.records["requests"], "dispatch", "restock", "sorting"])
        for row in data["final"]["tasks"]:
            with self.subTest(case=row["case"], changed=row["changed"]):
                for k in ("ok", "trace_ok", "answered"):
                    self.assertIs(row[k], True)
                if row["case"] in {"dispatch", "restock", "sorting"}:
                    target, = outputs(row["case"])
                    saved = row["changes"][target]
                    self.assertEqual(row["receipt"], {"path": target, "bytes": len(saved.encode("utf-8"))})
                    if row["case"] == "dispatch":
                        self.assertEqual(row["text"], saved)
                    else:
                        self.assertTrue(row["text"].startswith("Confirmed."))
                    self.assertEqual(row["actions"][-3:], ["select_csv", "write", "read"])
                    self.assertTrue(all(item["success"] for item in row["trace"]))
                else:
                    self.assertIsNone(row["receipt"])

    def test_sorting_reference_evidence(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "sorting-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["reference"]
        self.assertEqual(result["revision"], "6c21473b74007d93dcd2b13f58215c66f116f217")
        self.assertEqual(result["request"], cases["sorting"])
        self.assertEqual([r["changed"] for r in result["attempts"]], [False, True])
        for attempt in result["attempts"]:
            self.assertEqual(len(attempt["requests_seen"]), 7)
            self.assertEqual(attempt["status"], "scored")
            self.assertNotIn("partial", attempt)
            row = attempt["result"]
            self.assertEqual((row["case"], row["changed"]), ("sorting", attempt["changed"]))
            self.assertEqual(row["reason"], "round_limit")
            self.assertTrue(0 < row["seconds"] < 1800)
            self.assertIsNone(row["trace"])
            self.assertIsNone(row["trace_ok"])
            self.assertIsNone(supported("sorting", row["trace"]))
            self.assertEqual(row["actions"], {})
            self.assertEqual(row["snapshot"]["changes"], {})
            self.assertFalse(row["ok"])
            self.check_saved_files([{**row, **row["snapshot"]}])

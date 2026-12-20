"""Regrade recorded workspaces without a model or network."""

import json
from pathlib import Path
import tempfile

from cases import cases, exact_reply, outputs, pickup_reply, seed
from evidence import final_answer, supported
from record_checks import RecordChecks, hashes


class InspectionResults(RecordChecks):
    def test_inspection_exports(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "inspection-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        pickup = json.loads(path.with_name("pickup-runs.json").read_text(encoding="utf-8"))
        for key in ("model", "model_sha256", "server", "budget"):
            self.assertEqual(data[key], pickup[key])
        self.assertEqual(data["fixture_revision"], data["baseline"]["revision"])
        self.assertEqual(data["baseline"]["binary_sha256"], pickup["final"]["binary_sha256"])
        self.assertEqual(len({data[label]["binary_sha256"] for label in ("baseline", "interim", "final")}), 3)
        for label in ("baseline", "interim", "final"):
            run = data[label]
            names = ["inspection"]
            if label != "interim":
                names.extend(["dispatch", "pickup"])
            if label == "final":
                names.extend([*self.records["requests"], "restock", "sorting"])
            self.check_new_run(run, names)
            if label == "final":
                events = [event for row in run["tasks"] for event in row["trace"]]
                self.assertEqual(len(events), 81)
                self.assertTrue(all(event["success"] is True for event in events))
                self.assertEqual(sum(row["receipt"] is not None for row in run["tasks"]), 10)
            for row in run["tasks"]:
                case = row["case"]
                with self.subTest(run=label, case=case, changed=row["changed"]):
                    if label == "baseline" and case == "inspection" and row["changed"]:
                        self.assertEqual(row["actions"], ["read", "read", "select_csv"])
                        self.assertEqual(row["changes"], {})
                        self.assertIsNone(row["receipt"])
                        self.assertIn("The export was not saved.", row["text"])
                        self.assertEqual([row["ok"], row["trace_ok"], row["answered"]], [False] * 3)
                        continue
                    for flag in ("ok", "trace_ok", "answered"):
                        self.assertIs(row[flag], True)
                    if case not in {"inspection", "dispatch", "pickup", "restock", "sorting"}:
                        self.assertIsNone(row["receipt"])
                        continue
                    target, = outputs(case)
                    saved = row["changes"][target]
                    self.assertEqual(row["receipt"], {"path": target, "bytes": len(saved.encode())})
                    self.assertEqual(row["actions"][-3:], ["select_csv", "write", "read"])
                    self.assertTrue(all(step["success"] is True for step in row["trace"][-3:]))
                    if case == "pickup":
                        self.assertTrue(pickup_reply(row["text"], row["changed"]))
                    if case == "inspection" and label != "final":
                        self.assertEqual(row["text"], target)
                        self.assertTrue(row["answered"])
                    if label == "final" and case in {"inspection", "dispatch", "sorting", "restock"}:
                        self.assertEqual(row["text"],
                            f"Saved {target} and verified that all {len(saved.encode())} bytes matched.")
                    if label == "baseline" and case == "dispatch":
                        self.assertEqual(row["text"], "page.txt created successfully.")

    def test_inspection_reference(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "inspection-runs.json"
        record = json.loads(path.read_text(encoding="utf-8"))
        experiment = record["reference"]
        self.assertEqual(experiment["inspection_driver_revision"], "342b4d9049feaa6c78fbf0933faddd0a82bff7e4")
        self.assertEqual(experiment["requests"]["inspection"], record["final"]["requests"]["inspection"])
        runs = [row for row in experiment["attempts"] if row["case"] == "inspection"]
        self.assertEqual([row["changed"] for row in runs], [False, True])
        original, changed = runs
        self.assertEqual(original["status"], "scored")
        self.assertEqual(len(original["requests_seen"]), 7)
        result = original["result"]
        self.assertEqual(result["reason"], "round_limit")
        self.assertEqual(result["actions"], {"read_file": 6})
        self.assertEqual(result["trace"], [{"tool": "read_file", "path": None, "success": True}] * 6)
        self.assertIn("MAX_ROUNDS", result["text"])
        self.assertTrue(0 < result["seconds"] < 1800)
        self.assertEqual((result["case"], result["changed"]), ("inspection", False))
        self.assertIs(result["trace_ok"], supported("inspection", result["trace"]))
        self.assertFalse(result["trace_ok"])
        self.assertFalse(result["ok"])
        self.assertEqual(result["snapshot"]["changes"], {})
        self.check_saved_files([{**result, **result["snapshot"]}])

        self.assertEqual(changed["status"], "timeout")
        self.assertEqual(len(changed["requests_seen"]), 5)
        self.assertEqual(changed["limit_seconds"], 1800)
        self.assertNotIn("result", changed)
        self.assertNotIn("ok", changed)
        partial = changed["partial"]
        self.assertNotIn("ok", partial)
        self.assertNotIn("answered", partial)
        self.assertEqual((partial["case"], partial["changed"]), ("inspection", True))
        self.assertIs(partial["trace_ok"], supported("inspection", partial["trace"]))
        self.assertFalse(partial["trace_ok"])
        self.assertEqual(partial["trace"], [{"tool": "compact_context", "path": None, "success": True}] * 4)
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            seed(root, True, "inspection")
            self.assertEqual(partial["snapshot"], {
                "inputs_sha256": hashes(root), "files_sha256": hashes(root), "changes": {},
            })

    def test_kiln_baseline(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "kiln-runs.json"
        record = json.loads(path.read_text(encoding="utf-8"))
        reference = json.loads(path.with_name("inspection-runs.json").read_text(encoding="utf-8"))
        for key in ("model", "model_sha256", "server", "budget"):
            self.assertEqual(record[key], reference[key])
        self.assertEqual(record["fixture_revision"], "bc2ecfc1f9a5943e5404f7a0df2c6662c14ca2e6")
        run = record["ratchet"]
        self.assertEqual(run["revision"], record["fixture_revision"])
        self.assertEqual(run["binary_sha256"], reference["final"]["binary_sha256"])
        self.assertEqual(run["requests"], {"kiln": cases["kiln"]})
        self.assertEqual([a["changed"] for a in run["attempts"]], [False, True])
        for attempt in run["attempts"]:
            self.assertEqual(attempt["status"], "scored")
            result = attempt["result"]
            self.assertEqual((result["case"], result["changed"]), ("kiln", attempt["changed"]))
            self.assertIs(result["trace_ok"], supported("kiln", result["trace"]))
            self.assertIs(result["answered"], final_answer(result["completed"], result["text"]))
            self.assertIs(result["exact_reply_ok"], exact_reply("kiln", result["text"], result["changed"]))
            self.assertEqual(result["actions"], [event["tool"] for event in result["trace"]])
            self.check_saved_files([{**result, **result["snapshot"]}])
            self.assertEqual(len(attempt["requests_seen"]), 6)
            self.assertEqual(result["trace"], [
                {"tool": "read", "path": "firing.md", "success": True},
                {"tool": "read", "path": "ceramics.csv", "success": True},
                {"tool": "select_csv", "path": "ceramics.csv", "success": True},
            ])
            self.assertEqual(result["snapshot"]["changes"], {})
            self.assertIsNone(result["receipt"])
            self.assertTrue(result["completed"])
            self.assertFalse(result["answered"])
            self.assertIn("The export was not saved.", result["text"])
            for key in ("ok", "trace_ok", "exact_reply_ok"):
                self.assertIs(result[key], False)

    def test_kiln_followups(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "kiln-runs.json"
        record = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(record["reference"]["driver_revision"], record["fixture_revision"])
        self.assertEqual(record["reference"]["revision"], "6c21473b74007d93dcd2b13f58215c66f116f217")
        self.assertEqual(record["bounded"]["revision"], "4e2902dac06b7d767bc51b25270c916afd50fd40")
        self.assertEqual(record["count"]["revision"], "7ba2d6fb524f545dd2245b49687748f101f4d6c4")
        self.assertEqual(record["bounded"]["binary_sha256"], "2037da3b7f3db6785aa93b167b48a57f524cfd50400e7e56210b4bf82477dce5")
        self.assertEqual(record["count"]["binary_sha256"], "4c70f62069e9694b62689f74832e873097c7fe9cf1598958a63dad8b6de04947")
        for group in ("reference", "bounded", "count"):
            run = record[group]
            self.assertEqual(run["requests"], record["ratchet"]["requests"])
            self.assertEqual([a["changed"] for a in run["attempts"]], [False, True])
            for attempt in run["attempts"]:
                changed = attempt["changed"]
                with self.subTest(group=group, changed=changed):
                    self.assertTrue(attempt["requests_seen"])
                    for request in attempt["requests_seen"]:
                        self.assertEqual(set(request), {"bytes", "tools"})
                        self.assertGreater(request["bytes"], 0)
                    self.assertEqual(attempt["status"], "scored")
                    self.assertNotIn("partial", attempt)
                    result = attempt["result"]
                    self.assertEqual((result["case"], result["changed"]), ("kiln", changed))
                    self.assertIs(result["trace_ok"], supported("kiln", result["trace"]))
                    self.assertIs(result["exact_reply_ok"], exact_reply("kiln", result["text"], changed))
                    self.check_saved_files([{**result, **result["snapshot"]}])
                    if group != "reference":
                        self.assertIs(result["answered"], final_answer(result["completed"], result["text"]))
                        self.assertEqual(result["actions"], [e["tool"] for e in result["trace"]])
                    self.assertEqual(len(attempt["requests_seen"]), 7 if group == "reference" else 6)
                    if group == "reference":
                        self.assertEqual(result["reason"], "round_limit")
                        self.assertIn("MAX_ROUNDS", result["text"])
                        self.assertTrue(0 < result["seconds"] < 1800)
                        self.assertEqual(result["actions"], {"run_command": 6})
                        self.assertEqual(result["trace"], [{"tool": "run_command", "path": None, "success": True}] * 6)
                        self.assertIsNone(result["trace_ok"])
                        self.assertEqual(result["snapshot"]["changes"], {})
                        self.assertFalse(result["ok"])
                        self.assertFalse(result["exact_reply_ok"])
                        continue
                    size = 8 if changed else 12
                    self.assertTrue(result["ok"])
                    self.assertTrue(result["trace_ok"])
                    self.assertEqual(result["actions"], ["read", "read", "select_csv", "write", "read"])
                    self.assertEqual(result["receipt"], {"path": "queue.txt", "bytes": size})
                    if group == "bounded":
                        self.assertEqual(result["text"], "10")
                        self.assertTrue(result["answered"])
                        self.assertFalse(result["exact_reply_ok"])
                    else:
                        self.assertTrue(result["answered"])
                        self.assertTrue(result["exact_reply_ok"])
                        self.assertEqual(result["text"], str(size))
                        self.assertEqual(result["export_attempts"], [
                            {"tool": "select_csv", "status": "selected", "bytes": size, "matches_expected": True},
                            {"tool": "write", "status": "saved", "bytes": size, "matches_selection": True},
                        ])

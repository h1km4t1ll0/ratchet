"""Regrade the recorded final workspaces without a model or network."""

from collections import Counter
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from recorder import grade
from cases import cases, exact_reply, outputs, pickup_reply, seed, workspace
from evidence import final_answer, supported


def hashes(root):
    return {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in root.iterdir()}


class PublishedResults(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[2] / "docs" / "edit-runs.json"
        cls.records = json.loads(path.read_text(encoding="utf-8"))

    def test_projected_tool_calls(self):
        for agent in ("baseline", "ratchet", "ouroboros", "final"):
            entry = self.records[agent]
            self.assertRegex(entry["revision"], r"^[0-9a-f]{40}$")
            if agent != "ouroboros":
                self.assertRegex(entry["binary_sha256"], r"^[0-9a-f]{64}$")
            seen = set()
            for row in entry["tasks"]:
                case = row["case"]
                key = (case, row["changed"])
                with self.subTest(agent=agent, key=key):
                    self.assertNotIn(key, seen)
                    seen.add(key)
                    self.assertEqual(self.records["requests"][case], cases[case])
                    trace = row["trace"]
                    self.assertIs(supported(case, trace), row["trace_ok"])
                    if trace is None:
                        continue
                    allowed = set(workspace(*key)) | outputs(case) | {None}
                    for event in trace:
                        self.assertEqual(set(event), {"tool", "path", "success"})
                        self.assertIn(event["path"], allowed)
                        self.assertTrue(event["success"] is None or type(event["success"]) is bool)
                    actions = [item["tool"] for item in trace]
                    if agent == "ouroboros":
                        self.assertEqual(dict(Counter(actions)), row["actions"])
                    else:
                        self.assertEqual(actions, row["actions"])

    def test_final_workspace_grades(self):
        tasks = self.records["final"]["tasks"]
        self.assertCountEqual(
            [(r["case"], r["changed"]) for r in tasks],
            [(name, changed) for name in self.records["requests"] for changed in (False, True)],
        )
        self.check_saved_files(tasks)

    def check_saved_files(self, tasks):
        for row in tasks:
            case, changed = row["case"], row["changed"]
            with self.subTest(case=case, changed=changed), tempfile.TemporaryDirectory() as path:
                root = Path(path)
                seed(root, changed, case)
                self.assertEqual(hashes(root), row["inputs_sha256"])
                for name, value in row["changes"].items():
                    self.assertIn(name, {"service.ini", "package.json"} | outputs(case))
                    (root / name).write_bytes(value.encode("utf-8"))
                self.assertEqual(hashes(root), row["files_sha256"])
                self.assertIs(grade(case, row["text"], root, changed), row["ok"])

    def test_completed_readback_can_still_destroy_a_section(self):
        row = next(r for r in self.records["final"]["tasks"] if r["case"] == "maintenance" and not r["changed"])
        self.assertTrue(row["completed"])
        self.assertTrue(supported("maintenance", row["trace"]))
        self.assertFalse(row["ok"])
        self.assertEqual(row["changes"]["service.ini"].count("[api]"), 2)
        self.assertNotIn("[worker]", row["changes"]["service.ini"])

    def check_new_run(self, data, names):
        self.assertRegex(data["revision"], r"^[0-9a-f]{40}$")
        self.assertRegex(data["binary_sha256"], r"^[0-9a-f]{64}$")
        self.assertEqual(data["requests"], {name: cases[name] for name in names})
        tasks = data["tasks"]
        self.assertCountEqual(
            [(r["case"], r["changed"]) for r in tasks],
            [(name, changed) for name in names for changed in (False, True)],
        )
        self.check_saved_files(tasks)
        for row in tasks:
            with self.subTest(case=row["case"], changed=row["changed"]):
                self.assertIs(final_answer(row["completed"], row["text"]), row["answered"])
                self.assertIs(supported(row["case"], row["trace"]), row["trace_ok"])
                self.assertEqual([e["tool"] for e in row["trace"]], row["actions"])
                for event in row["trace"]:
                    self.assertEqual(set(event), {"tool", "path", "success"})
                    self.assertIn(event["path"], set(workspace(row["case"])) | outputs(row["case"]) | {None})

    def test_scoped_run(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "scoped-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.check_new_run(data, self.records["requests"])
        self.assertEqual(len(data["tasks"]), 12)
        for row in data["tasks"]:
            self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
            if row["case"] == "maintenance":
                self.assertEqual(row["actions"], ["read", "set_ini", "read"])

    def test_paging_measurements(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "dispatch-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.assertRegex(data["fixture_revision"], r"^[0-9a-f]{40}$")
        self.assertRegex(data["model_sha256"], r"^[0-9a-f]{64}$")
        for label in ("baseline", "revised", "attempt"):
            if label in data:
                self.check_new_run(data[label], ["dispatch"])
        before = data["baseline"]["tasks"]
        self.assertEqual(len(before), 2)
        self.assertEqual(sum(r["ok"] for r in before), 1)
        self.assertTrue(all(r["trace_ok"] and not r["answered"] for r in before))
        for row in data["revised"]["tasks"]:
            self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
            self.assertEqual(row["actions"], ["read", "read", "select_csv", "write", "read"])
            self.assertTrue(all(call["success"] is True for call in row["trace"]))
        for row in data["attempt"]["tasks"]:
            self.assertEqual(row["changes"], {})
            self.assertFalse(row["ok"] or row["trace_ok"] or row["answered"])
        self.assertIn("regression", data)
        self.check_new_run(data["regression"], self.records["requests"])
        for row in data["regression"]["tasks"]:
            self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
        for field in ("revision", "binary_sha256"):
            self.assertEqual(data["regression"][field], data["revised"][field])

    def test_paging_ouroboros_evidence(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "dispatch-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["ouroboros"]
        self.assertRegex(result["revision"], r"^[0-9a-f]{40}$")
        self.assertGreater(len(result["requests_seen"]), 0)
        if result["status"] == "scored":
            self.assertEqual(len(result["tasks"]), 1)
            row = result["tasks"][0]
            self.assertEqual((row["case"], row["changed"]), ("dispatch", False))
            self.assertIs(supported("dispatch", row["trace"]), row["trace_ok"])
            return
        self.assertEqual(result["status"], "timeout")
        self.assertNotIn("tasks", result)
        self.assertNotIn("ok", result)
        self.assertEqual(result["limit_seconds"], 1800)
        observed = result["last_observation"]
        self.assertNotIn("ok", observed)
        self.assertGreater(observed["elapsed_seconds"], 0)
        self.assertLess(observed["elapsed_seconds"], result["limit_seconds"])
        self.assertIs(supported("dispatch", observed["trace"]), observed["trace_ok"])
        self.assertEqual(observed["snapshot"]["changes"], {})
        with tempfile.TemporaryDirectory() as path:
            root = Path(path)
            seed(root, False, "dispatch")
            for key in ("inputs_sha256", "files_sha256"):
                self.assertEqual(observed["snapshot"][key], hashes(root))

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

    def test_restock_ouroboros_evidence(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "restock-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["ouroboros"]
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

    def test_sorting_ouroboros_evidence(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "sorting-runs.json"
        result = json.loads(path.read_text(encoding="utf-8"))["ouroboros"]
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

    def test_inspection_ouroboros(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "inspection-runs.json"
        record = json.loads(path.read_text(encoding="utf-8"))
        experiment = record["ouroboros"]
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
        self.assertEqual(record["ouroboros"]["driver_revision"], record["fixture_revision"])
        self.assertEqual(record["ouroboros"]["revision"], "6c21473b74007d93dcd2b13f58215c66f116f217")
        self.assertEqual(record["bounded"]["revision"], "4e2902dac06b7d767bc51b25270c916afd50fd40")
        self.assertEqual(record["count"]["revision"], "7ba2d6fb524f545dd2245b49687748f101f4d6c4")
        self.assertEqual(record["bounded"]["binary_sha256"], "2037da3b7f3db6785aa93b167b48a57f524cfd50400e7e56210b4bf82477dce5")
        self.assertEqual(record["count"]["binary_sha256"], "4c70f62069e9694b62689f74832e873097c7fe9cf1598958a63dad8b6de04947")
        for group in ("ouroboros", "bounded", "count"):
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
                    if group != "ouroboros":
                        self.assertIs(result["answered"], final_answer(result["completed"], result["text"]))
                        self.assertEqual(result["actions"], [e["tool"] for e in result["trace"]])
                    self.assertEqual(len(attempt["requests_seen"]), 7 if group == "ouroboros" else 6)
                    if group == "ouroboros":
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

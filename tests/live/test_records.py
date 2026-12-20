"""Regrade recorded workspaces without a model or network."""

from collections import Counter
import json
from pathlib import Path
import tempfile

from cases import cases, outputs, seed, workspace
from evidence import supported
from record_checks import RecordChecks, hashes


class EditResults(RecordChecks):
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

    def test_completed_readback_can_still_destroy_a_section(self):
        row = next(r for r in self.records["final"]["tasks"] if r["case"] == "maintenance" and not r["changed"])
        self.assertTrue(row["completed"])
        self.assertTrue(supported("maintenance", row["trace"]))
        self.assertFalse(row["ok"])
        self.assertEqual(row["changes"]["service.ini"].count("[api]"), 2)
        self.assertNotIn("[worker]", row["changes"]["service.ini"])

    def test_scoped_run(self):
        path = Path(__file__).resolve().parents[2] / "docs" / "scoped-runs.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        self.check_new_run(data, self.records["requests"])
        self.assertEqual(len(data["tasks"]), 12)
        for row in data["tasks"]:
            self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
            if row["case"] == "maintenance":
                self.assertEqual(row["actions"], ["read", "set_ini", "read"])

    def test_agent_split_preserves_both_workspaces_and_complete_turns(self):
        docs = Path(__file__).resolve().parents[2] / "docs"
        run = json.loads((docs / "agent-split-runs.json").read_text(encoding="utf-8"))
        before = json.loads((docs / "dispatch-runs.json").read_text(encoding="utf-8"))
        for key in ("model_sha256", "server"):
            self.assertEqual(run[key], before[key])
        self.assertEqual(run["budget"], "6 steps for Ratchet.")
        self.check_new_run(run, [*self.records["requests"], "dispatch"])
        calls = [call for row in run["tasks"] for call in row["trace"]]
        self.assertEqual(len(calls), 41)
        self.assertTrue(all(call["success"] is True for call in calls))
        previous = {
            (row["case"], row["changed"]): row
            for group in ("regression", "revised")
            for row in before[group]["tasks"]
        }
        for row in run["tasks"]:
            key = row["case"], row["changed"]
            with self.subTest(case=key):
                for field in ("inputs_sha256", "files_sha256"):
                    self.assertEqual(row[field], previous[key][field])
                self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"])
                if row["case"] == "dispatch":
                    self.assertEqual(row["actions"], ["read", "read", "select_csv", "write", "read"])
                    self.assertEqual(row["receipt"], {"path": "page.txt", "bytes": 7})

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

"""Regrade the recorded final workspaces without a model or network."""

from collections import Counter
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from cases import cases, grade, outputs, seed, workspace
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

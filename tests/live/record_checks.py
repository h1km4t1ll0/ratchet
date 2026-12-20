"""Shared checks for published workspace snapshots and tool traces."""

import hashlib
import json
import math
from pathlib import Path
import tempfile
import unittest

from recorder import grade
from regress import baseline, same
from cases import cases, outputs, seed, workspace
from evidence import final_answer, supported


def hashes(root):
    return {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in root.iterdir()}


class RecordChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[2] / "docs" / "edit-runs.json"
        cls.records = json.loads(path.read_text(encoding="utf-8"))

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

    def check_file_regressions(self, suite):
        self.assertRegex(suite["revision"], r"^[a-f0-9]{40}$")
        self.assertRegex(suite["engine_sha256"], r"^[a-f0-9]{64}$")
        prior = baseline()
        requests = successful = 0
        for turn in suite["tasks"]:
            case, changed = turn["case"], turn["changed"]
            self.assertIs(type(changed), bool)
            self.assertIs(type(turn["model_requests"]), int)
            self.assertGreater(turn["model_requests"], 0)
            requests += turn["model_requests"]
            original = prior.pop((case, changed))
            self.assertEqual(set(turn["delta"]), {"seconds"})
            row = {**original, **turn["delta"]}
            self.assertTrue(same(row, {**original, "seconds": row["seconds"]}))
            self.assertIn(type(row["seconds"]), (int, float))
            self.assertTrue(math.isfinite(row["seconds"]))
            self.assertGreater(row["seconds"], 0)
            self.check_saved_files([{**row, **row["snapshot"]}])
            for name in ("ok", "trace_ok", "completed", "answered"):
                self.assertIs(row[name], True)
            self.assertTrue(supported(case, row["trace"]))
            self.assertTrue(final_answer(row["completed"], row["text"]))
            self.assertTrue(all(call["success"] is True for call in row["trace"]))
            successful += len(row["trace"])
        self.assertFalse(prior)
        self.assertEqual((requests, successful), (57, 43))

"""Offline checks for bounded capture of reproducible synthetic file deltas."""

from pathlib import Path
import json
import os
import tempfile
import unittest

from after_timeout import partial
from cases import cases, seed
from recorder import snapshot


class Snapshots(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "drive"

    def test_unmodified_fixtures(self):
        for case in cases:
            for changed in (False, True):
                root = self.root / str(changed) / case
                seed(root, changed, case)
                record = snapshot(case, root, changed)
                self.assertEqual(record["inputs_sha256"], record["files_sha256"])
                self.assertEqual(record["changes"], {})

    def test_changed_bytes_and_wrong_results(self):
        seed(self.root, case="maintenance")
        name = "service.ini"
        data = "[alpha]\r\nsetting=ошибка\r\n"
        (self.root / name).write_bytes(data.encode("utf-8"))
        record = snapshot("maintenance", self.root, False)
        self.assertEqual(record["changes"], {name: data})
        self.assertNotEqual(record["inputs_sha256"][name], record["files_sha256"][name])

    def test_unexpected_content_not_captured(self):
        seed(self.root, case="dispatch")
        path = self.root / "page.txt"
        path.write_text("A27,A11", encoding="utf-8")
        self.assertEqual(snapshot("dispatch", self.root, False)["changes"], {"page.txt": "A27,A11"})
        for value in (b"\xff", b"x" * 8193, b"x" * 131073):
            path.write_bytes(value)
            self.assertIsNone(snapshot("dispatch", self.root, False))
        path.unlink()
        (self.root / "other").touch()
        self.assertIsNone(snapshot("dispatch", self.root, False))
        (self.root / "other").unlink()
        (self.root / "notes.md").write_text("unexpected", encoding="utf-8")
        self.assertIsNone(snapshot("dispatch", self.root, False))
        (self.root / "notes.md").unlink()
        self.assertIsNone(snapshot("dispatch", self.root, False))

    def test_never_follow_links_or_wait_on_a_writer(self):
        seed(self.root, case="dispatch")
        other = self.root.parent / "other"
        other.write_text("private", encoding="utf-8")
        path = self.root / "page.txt"
        for make in (lambda: path.symlink_to(other), lambda: os.link(other, path), lambda: os.mkfifo(path)):
            make()
            self.assertIsNone(snapshot("dispatch", self.root, False))
            path.unlink()
        alias = self.root.parent / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        self.assertIsNone(snapshot("dispatch", alias, False))


class IncompleteTurn(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.data = Path(temp.name)
        self.log = self.data / "logs" / "tools.jsonl"
        self.log.parent.mkdir()
        self.drive = self.data / "task_drives" / "bench1"

    def test_absent_or_incomplete_state_stays_ungraded(self):
        for log in (None, b'{"tool":', b'[]', b'\xff', b'x' * 4194305):
            if log is not None:
                self.log.write_bytes(log)
            result = partial("dispatch", True, self.data)
            self.assertNotIn("ok", result)
            self.assertNotIn("text", result)
            self.assertIsNone(result["trace"])
            self.assertIsNone(result["trace_ok"])
            self.assertIsNone(result["snapshot"])

    def test_partial_evidence_never_becomes_a_score(self):
        seed(self.drive, changed=True, case="dispatch")
        (self.drive / "page.txt").write_text("P07,P01", encoding="utf-8")
        events = [
            {"type": "tool_call", "task_id": "bench1", "tool": name,
             "args": {"path": path, "secret": "never include me"}, "is_error": False}
            for name, path in (("read_file", "paging.txt"), ("read_file", "alerts.csv"),
                               ("write_file", "page.txt"), ("read_file", "page.txt"))
        ]
        self.log.write_text("\n".join(map(json.dumps, events)), encoding="utf-8")
        result = partial("dispatch", True, self.data)
        self.assertEqual(set(result), {"case", "changed", "trace", "trace_ok", "snapshot"})
        self.assertTrue(result["trace_ok"])
        self.assertNotIn("never include me", json.dumps(result))
        self.assertEqual(result["snapshot"]["changes"], {"page.txt": "P07,P01"})

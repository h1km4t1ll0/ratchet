"""Private sync credentials and lifecycle locks on a disposable local filesystem."""

import os
from pathlib import Path
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from runtime.personal.client import Problem
from runtime.personal.sync_store import Store


class SyncStore(unittest.TestCase):
    def setUp(self):
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        temporary = TemporaryDirectory(dir=build)
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.folder = self.base / "state"
        self.folder.mkdir(mode=0o700)
        self.path = self.folder / "provider.json"

    def test_persistent_replacement_and_idempotent_remove(self):
        record = {"synthetic": "κλειδί", "state": [True, None, {"count": 3}]}
        with Store(str(self.folder)) as store:
            self.assertIsNone(store.read(self.path.name, optional=True))
            with self.assertRaises(Problem):
                store.read(self.path.name)
            store.write(self.path.name, record)
            self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        with Store(self.folder) as store:
            self.assertEqual(store.read(self.path.name), record)
            with self.path.open("rb") as prior:
                store.write(self.path.name, {})
                self.assertNotEqual(os.fstat(prior.fileno()).st_ino, self.path.stat().st_ino)
            self.assertEqual(store.read(self.path.name), {})
            store.delete(self.path.name)
            store.delete(self.path.name)
            self.assertFalse(self.path.exists())

    def test_private_explicit_absolute_directory_only(self):
        link = self.base / "alias"
        link.symlink_to(self.base, target_is_directory=True)
        leaf = self.base / "leaf"
        leaf.symlink_to(self.folder, target_is_directory=True)
        for directory in ("state", self.base / "missing", self.folder / ".." / "state",
                          link / "state", leaf, "//state"):
            with self.subTest(directory=directory), self.assertRaises(Problem), Store(directory):
                self.fail()
        self.assertFalse((self.base / "missing").exists())
        self.folder.chmod(0o750)
        with self.assertRaises(Problem), Store(self.folder):
            self.fail()
        self.folder.chmod(0o700)
        with patch("runtime.personal.sync_store.os.getuid", return_value=-1):
            with self.assertRaises(Problem), Store(self.folder):
                self.fail()

    def test_pinned_directory_and_closed_handles(self):
        moved = self.base / "old"
        with Store(self.folder) as store:
            self.folder.rename(moved)
            self.folder.mkdir(mode=0o700)
            store.write(self.path.name, {})
            self.assertTrue((moved / self.path.name).is_file())
            self.assertFalse(self.path.exists())
            moved.chmod(0o755)
            with self.assertRaises(Problem):
                store.read(self.path.name)
        with self.assertRaises(Problem):
            store.write(self.path.name, {})

    def test_only_literal_record_and_lock_names(self):
        with Store(self.folder) as store:
            for name in ("../escape.json", str(self.path), "sub/file.json", "x.json\n",
                         "worker.lock", ".private.json", "file\0.json", "control.lock", None):
                with self.subTest(name=name):
                    with self.assertRaises(Problem):
                        store.read(name, optional=True)
                    with self.assertRaises(Problem):
                        store.write(name, {})
                    with self.assertRaises(Problem):
                        store.delete(name)
            for name in ("provider.json", "unknown.lock", "../worker.lock"):
                with self.assertRaises(Problem), store.lock(name):
                    self.fail()

    def test_reject_unsafe_record_or_lock_even_if_optional(self):
        target = self.base / "private"
        target.write_bytes(b"{}")
        target.chmod(0o600)
        with Store(self.folder) as store:
            for kind, create in (
                ("symlink", lambda path: path.symlink_to(target)),
                ("hardlink", lambda path: os.link(target, path)),
                ("fifo", lambda path: os.mkfifo(path, 0o600)),
                ("mode", lambda path: (path.write_bytes(b"{}"), path.chmod(0o640))),
            ):
                with self.subTest(kind=kind):
                    create(self.path)
                    with self.assertRaises(Problem):
                        store.read(self.path.name, optional=True)
                    with self.assertRaises(Problem):
                        store.write(self.path.name, {})
                    with self.assertRaises(Problem):
                        store.delete(self.path.name)
                    self.path.unlink()
                    lock = self.folder / "worker.lock"
                    create(lock)
                    with self.assertRaises(Problem), store.lock(lock.name):
                        self.fail()
                    lock.unlink()
                    self.assertEqual(target.read_bytes(), b"{}")

    def test_only_strict_utf8_json_objects(self):
        with Store(self.folder) as store:
            for raw in (b"[]", b"null", b'{"a":{"b":1,"b":2}}', b'{"a":NaN}', b'{"a":1e999}',
                        b'{"a":Infinity}', b'{"a":"\\udc00"}', b'{"a":"\xff"}', b"{} secret-marker",
                        b"{}" + b" " * 16383, b'{"a":' + b"[" * 2000 + b"]" * 2000 + b"}"):
                self.path.write_bytes(raw)
                self.path.chmod(0o600)
                with self.assertRaises(Problem) as failure:
                    store.read(self.path.name, optional=True)
                self.assertNotIn("secret-marker", str(failure.exception))
            self.path.write_bytes(b"{}" + b" " * 16382)
            self.assertEqual(store.read(self.path.name), {})
            for invalid in ([], {1: "abc"}, {"nested": [{1: 2}]}, {"a": float("inf")}, {"a": object()},
                            {"a": "\udc00"}, {"a": "é" * 8192}):
                with self.assertRaises(Problem):
                    store.write(self.path.name, invalid)
                self.assertEqual(store.read(self.path.name), {})

    def test_failure_before_publish_preserves_previous_record_and_redacts_errors(self):
        with Store(self.folder) as store:
            store.write(self.path.name, {"version": 1})
            for operation in ("fsync", "replace"):
                with patch("runtime.personal.sync_store.os." + operation, side_effect=OSError("secret-marker")):
                    with self.assertRaises(Problem) as failure:
                        store.write(self.path.name, {"version": 2})
                self.assertNotIn("secret-marker", str(failure.exception))
                self.assertEqual(store.read(self.path.name), {"version": 1})
                self.assertEqual(list(self.folder.iterdir()), [self.path])

    def test_restart_never_promotes_or_leaves_an_interrupted_replacement(self):
        pending = self.folder / ".provider.json.pending"
        with Store(self.folder) as store:
            store.write(self.path.name, {"version": 1})
        pending.write_bytes(b'{"version":2}')
        pending.chmod(0o600)
        with Store(self.folder) as store:
            self.assertEqual(store.read(self.path.name), {"version": 1})
            store.write(self.path.name, {"version": 3})
            self.assertFalse(pending.exists())
            self.assertEqual(store.read(self.path.name), {"version": 3})
            pending.write_bytes(b'{"version":')
            pending.chmod(0o600)
            store.delete(self.path.name)
            self.assertFalse(pending.exists())
            pending.symlink_to(self.base)
            with self.assertRaises(Problem):
                store.write(self.path.name, {})
            self.assertTrue(pending.is_symlink())

    def test_flushes_data_then_directory_and_flushes_deletions(self):
        synced = []
        real_fsync = os.fsync

        def sync(fd):
            synced.append(stat.S_IFMT(os.fstat(fd).st_mode))
            real_fsync(fd)

        with patch("runtime.personal.sync_store.os.fsync", side_effect=sync), Store(self.folder) as store:
            store.write(self.path.name, {})
            self.assertEqual(synced, [stat.S_IFREG, stat.S_IFDIR])
            store.delete(self.path.name)
            self.assertEqual(synced, [stat.S_IFREG, stat.S_IFDIR, stat.S_IFDIR])

    def test_worker_exclusion_across_processes(self):
        probe = """
from runtime.personal.client import Problem
from runtime.personal.sync_store import Store
import sys
with Store(sys.argv[1]) as store:
    try:
        with store.lock("worker.lock"):
            sys.exit(0)
    except Problem:
        sys.exit(2)
"""
        command = [sys.executable, "-B", "-c", probe, str(self.folder)]
        root = Path(__file__).resolve().parents[1]
        with Store(self.folder) as store, store.lock("worker.lock"):
            self.assertEqual(subprocess.run(command, cwd=root, timeout=5).returncode, 2)
        self.assertEqual(subprocess.run(command, cwd=root, timeout=5).returncode, 0)

    def test_nonblocking_independent_locks_release_on_exception(self):
        with Store(self.folder) as first, Store(self.folder) as second:
            with self.assertRaisesRegex(ValueError, "caller"), first.lock("worker.lock"):
                with self.assertRaises(Problem), second.lock("worker.lock"):
                    self.fail()
                with second.lock("control.lock"):
                    self.assertEqual(stat.S_IMODE((self.folder / "worker.lock").stat().st_mode), 0o600)
                raise ValueError("caller")
            with second.lock("worker.lock"):
                with self.assertRaises(Problem), first.lock("worker.lock"):
                    self.fail()


if __name__ == "__main__":
    unittest.main()

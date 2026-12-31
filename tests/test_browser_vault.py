"""Offline publication of already sealed, synthetic browser profile envelopes."""

import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "runtime/computer"))
from browser_vault import ProfileVault


ORIGIN = "https://example.org"
BLOB = bytes(range(45))
NEXT = bytes(reversed(BLOB))
LIMIT = 16 * 1024 * 1024 + 16


class BrowserVault(unittest.TestCase):
    def setUp(self):
        (ROOT / "build").mkdir(exist_ok=True)
        temporary = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name) / "profiles"

    def vault(self, tenant="team_A", origin=ORIGIN, name="desk-1", directory=None):
        return ProfileVault(directory or self.directory, tenant, origin, name)

    def publish(self):
        with self.vault() as active:
            self.assertIsNone(active.read())
            active.save(BLOB)
            return self.directory / (active.scope + ".vault")

    def test_round_trip_restart_and_offline_forget(self):
        path = self.publish()
        self.assertEqual(path.read_bytes(), BLOB)
        self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
        for file in self.directory.iterdir():
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
            self.assertRegex(file.name, r"^[a-f0-9]{64}\.(vault|lock)$")
        with self.vault() as active:
            self.assertEqual(active.read(), BLOB)
            active.save(NEXT)
            self.assertEqual(active.read(), NEXT)
        with self.vault() as active:
            self.assertEqual(active.read(), NEXT)
            self.assertTrue(active.forget())
            self.assertFalse(active.forget())
            self.assertIsNone(active.read())
        self.assertFalse(path.exists())
        self.assertTrue(all(file.stat().st_size == 0 for file in self.directory.iterdir()))

    def test_only_named_https_canonical_origin_and_bounded_identifiers(self):
        for origin in ("", "http://example.org", ORIGIN + "/", ORIGIN + ":443", "https://127.0.0.1",
                       "https://a.internal", "https://Example.org", "https://test@a.org", ORIGIN + "\n"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                self.vault(origin=origin)
        for tenant in ("", None, "..", "a" * 65):
            with self.assertRaises(ValueError):
                self.vault(tenant=tenant)
        for name in (None, "", 42, ".", "A", "-a", "_b", "a:b", "a/b", "a\n", "a" * 33):
            with self.assertRaises(ValueError):
                self.vault(name=name)
        self.assertFalse(self.directory.exists())

    def test_scope_and_lock_separate_every_pairing(self):
        with self.vault() as active:
            active.save(BLOB)
            self.assertRegex(active.scope, "^[a-f0-9]{64}$")
            for other in (self.vault(tenant="Team_A"), self.vault(origin="https://else.org"),
                          self.vault(name="1_x"), self.vault(name="0" * 32)):
                with other as peer:
                    self.assertNotEqual(active.scope, peer.scope)
                    self.assertIsNone(peer.read())
                    self.assertFalse(peer.forget())
                    peer.save(NEXT)
            with patch.object(Path, "cwd", return_value=self.directory.parent):
                self.assertNotEqual(active.scope, self.vault().scope)
                with self.assertRaises(ValueError):
                    active.check()
            with patch("os.getuid", return_value=os.getuid() + 1):
                self.assertNotEqual(active.scope, self.vault().scope)
                with self.assertRaises(ValueError):
                    active.check()
            self.assertEqual(active.read(), BLOB)

    def test_no_access_without_lock_or_concurrent_lease_even_for_deletion(self):
        vault = self.vault()
        with vault as active:
            for contender in (vault, self.vault()):
                with self.assertRaises((ValueError, BlockingIOError)), contender:
                    self.fail("A concurrent lease must not start")
            active.save(BLOB)
        for operation in (active.check, active.read, active.forget, lambda: active.save(NEXT)):
            with self.assertRaises(ValueError):
                operation()
        with vault as restarted:
            self.assertEqual(restarted.read(), BLOB)

    def test_refuse_truncated_or_oversized_data_but_allow_offline_forget(self):
        for size in (0, 44, LIMIT + 1):
            path = self.publish()
            with path.open("wb") as stream:
                stream.truncate(size)
            with self.vault() as active:
                with self.assertRaises(ValueError):
                    active.read()
                with self.assertRaises(ValueError):
                    active.save(NEXT)
                self.assertTrue(active.forget())
        with self.vault() as active:
            for data in (None, "bad", bytearray(BLOB), BLOB[:-1], bytes(LIMIT + 1)):
                with self.assertRaises(ValueError):
                    active.save(data)
                self.assertIsNone(active.read())

    def test_replaced_directory_lock_record_or_missing_record_invalidates_session(self):
        path = self.publish()
        lock, = self.directory.glob("*.lock")
        for target in (path, lock, self.directory):
            with self.vault() as active:
                self.assertEqual(active.read(), BLOB)
                moved = target.rename(self.directory.parent / "moved")
                if target == self.directory:
                    target.mkdir(mode=0o700)
                else:
                    target.touch(mode=0o600)
                    target.write_bytes(moved.read_bytes())
                for operation in (active.check, active.read, active.forget, lambda: active.save(NEXT)):
                    with self.assertRaises((ValueError, OSError)):
                        operation()
                if target.is_dir():
                    target.rmdir()
                else:
                    target.unlink()
                moved.rename(target)
        with self.vault() as active:
            path.unlink()
            with self.assertRaises(ValueError):
                active.save(NEXT)
        self.assertFalse(path.exists())

    def test_metadata_on_an_empty_lock_does_not_invalidate_the_lease(self):
        path = self.publish()
        with self.vault() as active:
            lock = path.with_suffix(".lock")
            before = lock.stat()
            os.utime(lock, ns=(before.st_atime_ns, before.st_mtime_ns))
            active.check()
            self.assertEqual(active.read(), BLOB)
            lock.chmod(0o644)
            with self.assertRaises(ValueError):
                active.check()

    def test_same_size_overwrite_is_rejected_even_with_restored_mtime(self):
        path = self.publish()
        with self.vault() as active:
            self.assertEqual(active.read(), BLOB)
            before = path.stat()
            times = before.st_atime_ns, before.st_mtime_ns
            os.utime(path, ns=times)
            active.check()
            path.write_bytes(NEXT)
            os.utime(path, ns=times)
            for operation in (active.check, active.read, active.forget, lambda: active.save(BLOB)):
                with self.assertRaises(ValueError):
                    operation()
        self.assertEqual(path.read_bytes(), NEXT)

    def test_foreign_process_or_unexpected_record_cannot_publish(self):
        with self.vault() as active:
            with patch("os.getpid", return_value=os.getpid() + 1), self.assertRaises(ValueError):
                active.save(BLOB)
            path = self.directory / (active.scope + ".vault")
            path.touch(mode=0o600)
            path.write_bytes(NEXT)
            with self.assertRaises(ValueError):
                active.save(BLOB)
        with self.vault() as active:
            self.assertEqual(active.read(), NEXT)
            path.write_bytes(BLOB + b"x")
            with self.assertRaises(ValueError):
                active.forget()
        self.assertEqual(path.read_bytes(), BLOB + b"x")

    def test_foreign_pending_file_is_neither_published_nor_cleaned_up(self):
        path = self.publish()
        pending = path.with_suffix(".pending")

        def swap(fd):
            pending.unlink()
            pending.touch(mode=0o600)
            pending.write_bytes(BLOB)

        with self.vault() as active:
            with patch("os.fsync", side_effect=swap), self.assertRaises(ValueError):
                active.save(NEXT)
        self.assertEqual(pending.read_bytes(), BLOB)
        self.assertEqual(path.read_bytes(), BLOB)

    def test_record_replaced_during_save_is_not_overwritten(self):
        path = self.publish()
        replacement = path.with_suffix(".replacement")
        replacement.touch(mode=0o600)
        replacement.write_bytes(NEXT)
        with self.vault() as active:
            with patch("os.fsync", side_effect=lambda fd: replacement.rename(path)), self.assertRaises(ValueError):
                active.save(BLOB)
        self.assertEqual(path.read_bytes(), NEXT)
        self.assertFalse(list(self.directory.glob("*.pending")))

    def test_interrupted_publication_preserves_previous_data(self):
        path = self.publish()
        with self.vault() as active:
            with patch("os.replace", side_effect=OSError), self.assertRaises(OSError):
                active.save(NEXT)
            self.assertEqual(active.read(), BLOB)
            self.assertFalse(list(self.directory.glob("*.pending")))
            with patch("os.replace", side_effect=OSError), patch("os.unlink"), self.assertRaises(OSError):
                active.save(NEXT)
        self.assertEqual(path.read_bytes(), BLOB)
        with self.vault() as active:
            with self.assertRaises(ValueError):
                active.read()
            self.assertTrue(active.forget())
        self.assertFalse(list(self.directory.glob("*.pending")))

    def test_refuses_links_insecure_modes_and_special_files(self):
        path = self.publish()
        alias = self.directory.parent / "alias"
        alias.symlink_to(self.directory)
        for folder in (alias, alias / "new", self.directory / ".." / "other"):
            with self.assertRaises((ValueError, OSError)), self.vault(directory=folder):
                self.fail("Unsafe directory")
        self.assertFalse((self.directory / "new").exists())
        self.directory.chmod(0o755)
        with self.assertRaises(ValueError), self.vault():
            self.fail("Public directory")
        self.directory.chmod(0o700)
        lock, = self.directory.glob("*.lock")
        for target in (lock, path):
            target.chmod(0o644)
            with self.assertRaises(ValueError), self.vault():
                self.fail("Public file")
            target.chmod(0o600)
            original = target.rename(target.with_suffix(".original"))
            for install in (lambda: target.symlink_to(original), lambda: os.link(original, target),
                            lambda: os.mkfifo(target, 0o600)):
                install()
                with self.assertRaises((ValueError, OSError)), self.vault():
                    self.fail("Unsafe file")
                target.unlink()
            original.rename(target)
        self.assertEqual(path.read_bytes(), BLOB)


if __name__ == "__main__":
    unittest.main()

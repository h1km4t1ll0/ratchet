"""Owner-only, per-installation checkpoints contain a page position and no session state."""

import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "runtime/computer"))
from browser_checkpoint import Checkpoint


ORIGIN = "https://example.org"
PAGE = {"url": ORIGIN + "/public/resource-2.0", "top": 37}


class BrowserCheckpoint(unittest.TestCase):
    def setUp(self):
        (ROOT / "build").mkdir(exist_ok=True)
        temporary = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name) / "checkpoints"
        self.store = Checkpoint(self.directory, "team_A", ORIGIN)

    def save_page(self):
        self.store.save(PAGE)
        path, = self.directory.iterdir()
        return path

    def test_round_trip_restart_replace_and_forget(self):
        self.assertIsNone(self.store.read())
        self.assertFalse(self.store.forget())
        self.assertFalse(self.directory.exists())
        path = self.save_page()
        self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        self.assertNotIn("team_A", path.name + path.read_text())
        self.assertNotIn(str(ROOT), path.read_text())
        restarted = Checkpoint(self.directory, "team_A", ORIGIN)
        self.assertEqual(restarted.read(), PAGE)
        for url in (ORIGIN + "/", ORIGIN + "/a._~-0/ok/", (ORIGIN + "/").ljust(1024, "a")):
            new = {"url": url, "top": 10_000_000}
            restarted.save(new, expected=self.store.read())
            self.assertEqual(self.store.read(), new)
        self.assertTrue(restarted.forget())
        self.assertIsNone(self.store.read())
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_bound_to_tenant_origin_and_installation_even_after_copy(self):
        original = self.save_page()
        with patch.object(Path, "cwd", return_value=self.directory.parent):
            other_installation = Checkpoint(self.directory, "team_A", ORIGIN)
        with patch("os.getuid", return_value=os.getuid() + 1):
            other_user = Checkpoint(self.directory, "team_A", ORIGIN)
        for other, url in ((Checkpoint(self.directory, "team_B", ORIGIN), ORIGIN),
                           (Checkpoint(self.directory, "team_A", "https://else.org"), "https://else.org"),
                           (other_installation, ORIGIN), (other_user, ORIGIN)):
            self.assertIsNone(other.read())
            self.assertFalse(other.forget())
            other.save({"url": url + "/", "top": 0})
            copy, = set(self.directory.iterdir()) - {original}
            copy.write_bytes(original.read_bytes())
            with self.assertRaises(ValueError):
                other.read()
            self.assertTrue(other.forget())
            self.assertEqual(self.store.read(), PAGE)

    def test_only_a_canonical_https_domain_and_valid_tenant(self):
        for origin in ("", "http://example.org", "HTTPS://example.org", ORIGIN + "/",
                       ORIGIN + ":443", ORIGIN + "\n", "https://127.0.0.1", "https://localhost",
                       "https://Example.org", "https://a@b.org", "https://a-.org",
                       "https://-a.org", "https://a..org", "https://a.0x1", "https://a.org.",
                       "https://" + "a" * 64 + ".com", "https://" + "long." * 51 + "com"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                Checkpoint(self.directory, "team", origin)
        for tenant in ("", None, "../", "a" * 65):
            with self.assertRaises(ValueError):
                Checkpoint(self.directory, tenant, ORIGIN)

    def test_stale_review_cannot_overwrite_delete_or_restore_a_deleted_record(self):
        second = Checkpoint(self.directory, "team_A", ORIGIN)
        self.store.save(PAGE, expected=None)
        with self.assertRaises(ValueError):
            second.save(dict(PAGE, top=17), expected=None)
        prior = second.read()
        changed = dict(PAGE, top=42)
        self.store.save(changed, expected=PAGE)
        with self.assertRaises(ValueError):
            second.save(PAGE, expected=prior)
        with self.assertRaises(ValueError):
            second.forget(expected=prior)
        self.assertEqual(self.store.read(), changed)
        self.assertTrue(self.store.forget())
        with self.assertRaises(ValueError):
            second.save(PAGE, expected=changed)
        self.assertIsNone(self.store.read())

    def test_refused_save_preserves_previous_position(self):
        self.save_page()
        invalid = [None, [], {}, {"url": ORIGIN + "/"}, dict(PAGE, cookie="private")]
        invalid += [dict(PAGE, top=top) for top in (True, 1.0, -1, 10_000_001, "3", None)]
        invalid += [dict(PAGE, url=url) for url in (None, 42, "https://a@example.org/",
                                                    "https://example.org.evil.org/", "http://example.org/")]
        invalid += [dict(PAGE, url=ORIGIN + path) for path in (
            "", "//", "/a//", "/a//b", "/a/..", "/./", "/../b", "/?private", "/#private",
            "/a%2fb", "/%2e", "/b\\c", "/x\n", "/é", "/a+", "/" + "a" * 1024)]
        for position in invalid:
            with self.subTest(position=position), self.assertRaises(ValueError) as raised:
                self.store.save(position)
            self.assertNotIn("private", str(raised.exception))
        self.assertEqual(self.store.read(), PAGE)

    def test_corruption_requires_explicit_deletion(self):
        path = self.save_page()
        valid = path.read_bytes()
        extra = json.loads(valid)
        extra["cookies"] = []
        for raw in (b"", b"{", b"\xff", b"null", b"[" * 1500, b" " * 16384,
                    valid.replace(b'"top"', b'"top":1,"top"'), valid.replace(b"/public", b"/.."),
                    valid.replace(b"37}", b"true}"), json.dumps(extra).encode()):
            path.write_bytes(raw)
            with self.subTest(raw=raw[:12]), self.assertRaises(ValueError):
                self.store.read()
            with self.assertRaises(ValueError):
                self.store.save(PAGE)
            self.assertTrue(self.store.forget())
            self.save_page()

    def assert_inaccessible(self, store):
        for operation in (store.read, store.forget, lambda: store.save(PAGE)):
            with self.assertRaises((ValueError, OSError)):
                operation()

    def test_refuse_untrusted_files_and_directories_without_following_links(self):
        path = self.save_page()
        with patch("os.getuid", return_value=os.getuid() + 1):
            self.assert_inaccessible(self.store)
        for target, unsafe, private in ((self.directory, 0o755, 0o700), (path, 0o644, 0o600)):
            target.chmod(unsafe)
            self.assert_inaccessible(self.store)
            target.chmod(private)
        alias = self.directory.parent / "alias"
        alias.symlink_to(self.directory)
        self.assert_inaccessible(Checkpoint(alias, "team_A", ORIGIN))
        self.assert_inaccessible(Checkpoint(alias / "nested", "team_A", ORIGIN))
        self.assertFalse((self.directory / "nested").exists())
        backup = path.rename(self.directory / "backup")
        path.symlink_to(backup)
        self.assert_inaccessible(self.store)
        path.unlink()
        os.link(backup, path)
        self.assert_inaccessible(self.store)
        path.unlink()
        os.mkfifo(path, 0o600)
        self.assert_inaccessible(self.store)
        path.unlink()
        backup.rename(path)
        self.assertEqual(self.store.read(), PAGE)

    def test_forget_removes_an_interrupted_save_only_for_this_pairing(self):
        other = Checkpoint(self.directory, "other", ORIGIN)
        other.save(PAGE)
        with patch("os.replace", side_effect=OSError), patch("os.unlink"), self.assertRaises(OSError):
            self.store.save(PAGE)
        self.assertIsNone(self.store.read())
        self.assertEqual(len(list(self.directory.iterdir())), 2)
        self.assertTrue(self.store.forget())
        self.assertEqual(len(list(self.directory.iterdir())), 1)
        self.assertEqual(other.read(), PAGE)

    def test_failed_publication_preserves_previous_checkpoint_and_cleans_up(self):
        path = self.save_page()
        with patch("os.replace", side_effect=OSError), self.assertRaises(OSError):
            self.store.save(dict(PAGE, top=100), expected=PAGE)
        self.assertEqual(list(self.directory.iterdir()), [path])
        self.assertEqual(self.store.read(), PAGE)


if __name__ == "__main__":
    unittest.main()

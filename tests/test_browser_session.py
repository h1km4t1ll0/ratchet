"""The local profile passphrase and encrypted container channel never reach the broker."""

import base64
import getpass
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
import warnings

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
from browser_session import ProfileSession


class ProfileChannel(unittest.TestCase):
    def setUp(self):
        self.vault = Mock(scope="a" * 64)
        self.vault.read.return_value = None
        self.adapter = Mock()
        self.adapter.stdin = io.StringIO()
        self.adapter.wait.return_value = 0
        self.secret = "sample in-memory fixture"
        self.key = b"x" * 32
        self.sealed = b"A" * 50
        self.session = ProfileSession(self.vault)
        kdf = patch("hashlib.scrypt", return_value=self.key)
        self.derive = kdf.start()
        self.addCleanup(kdf.stop)
        self.prompt = patch("getpass.getpass", return_value=self.secret)
        self.ask = self.prompt.start()
        self.addCleanup(self.prompt.stop)

    def test_create_and_use_only_private_channel(self):
        self.session.unlock()
        self.assertEqual(self.ask.call_count, 2)
        self.session.start(self.adapter)
        start = json.loads(self.adapter.stdin.getvalue())
        self.assertEqual(start, dict(profile="start", key=base64.b64encode(self.key).decode(),
                                     scope=self.vault.scope, sealed=""))
        self.assertNotIn(self.secret, self.adapter.stdin.getvalue())
        self.vault.save.assert_not_called()
        self.adapter.stdout = io.StringIO(json.dumps(dict(sealed=base64.b64encode(self.sealed).decode())) + "\n")
        self.session.finish(self.adapter)
        self.adapter.wait.assert_called_once()
        self.vault.save.assert_called_once_with(self.derive.call_args.kwargs["salt"] + self.sealed)

    def test_resume_uses_existing_salt_and_does_not_send_passphrase(self):
        self.vault.read.return_value = b"b" * 16 + self.sealed
        self.session.unlock()
        self.ask.assert_called_once()
        self.assertEqual(self.derive.call_args.kwargs["salt"], b"b" * 16)
        self.session.start(self.adapter)
        msg = json.loads(self.adapter.stdin.getvalue())
        self.assertEqual(base64.b64decode(msg["sealed"]), self.sealed)
        self.assertNotIn(self.secret, self.adapter.stdin.getvalue())
        with self.assertRaises(ValueError):
            self.session.start(self.adapter)

    def test_weak_or_mismatched_entry_and_echo_fallback_refused(self):
        for entries in (["short"], [self.secret, "a different phrase"], [" " * 18], ["a" * 1100]):
            self.ask.side_effect = entries
            with self.assertRaises(ValueError):
                self.session.unlock()
        def unsafe(*args, **kwargs):
            warnings.warn("may echo", getpass.GetPassWarning)
            self.fail("echo fallback reached")
        self.ask.side_effect = unsafe
        with self.assertRaises(ValueError):
            self.session.unlock()
        self.derive.assert_not_called()
        self.vault.save.assert_not_called()

    def test_malformed_or_interrupted_save_cannot_replace_the_previous_file(self):
        good = json.dumps(dict(sealed=base64.b64encode(self.sealed).decode()))
        for line, status in (("", 0), ("{}", 0), ("null", 0), ('{"sealed":"!?"}', 0),
                             ('{"sealed":"YWJj"}', 0), (good[:-1] + ',"text":"sample"}', 0),
                             ('{"sealed":"bad",' + good[1:], 0), (good + "\n" + good, 0),
                             (good, 1), ('{"text":"private"}', 0)):
            session = ProfileSession(self.vault)
            session.unlock()
            self.adapter.stdin = io.StringIO()
            self.adapter.stdout = io.StringIO(line + "\n")
            self.adapter.wait.return_value = status
            session.start(self.adapter)
            with self.assertRaises(ValueError) as error:
                session.finish(self.adapter)
            self.assertNotIn("private", str(error.exception))
            self.vault.save.assert_not_called()


if __name__ == "__main__":
    unittest.main()

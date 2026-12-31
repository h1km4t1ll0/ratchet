"""Synthetic terminal onboarding. No authentication or network is attempted."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import tempfile
from unittest import TestCase
from unittest.mock import patch

from runtime.personal import sync


class LocalSetup(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.dest = self.home / ".ratchet-sync-work"

    def run_setup(self, service="github", label="work", save="SAVE", tty=True, keys=None):
        output = StringIO()
        prompts = [service, "demo/source", "", "alice", "", "", label, save]
        secrets = ["temporary-password", "private-provider-value", "client-secret", "refresh-token"]
        with (patch("pathlib.Path.home", return_value=self.home), patch("sys.stdin.isatty", return_value=tty),
              redirect_stdout(output), redirect_stderr(output), patch.object(output, "isatty", return_value=True),
              patch("builtins.input", side_effect=prompts), patch("getpass.getpass", side_effect=keys or secrets) as ask,
              patch("http.client.HTTPConnection.connect", side_effect=AssertionError("network"))):
            result = sync.main(["setup"])
        self.assertFalse(any(value in output.getvalue() for value in secrets))
        return result, ask.call_count, output.getvalue()

    def test_setup_writes_only_the_reviewed_private_files(self):
        result, calls, output = self.run_setup()
        self.assertEqual((result, calls), (0, 2))
        self.assertIn("sync enable", output)
        self.assertEqual(self.dest.stat().st_mode & 0o777, 0o700)
        files = {path.name: path for path in self.dest.iterdir()}
        self.assertEqual(set(files), {"ratchet.json", "config.json", "provider.json"})
        self.assertTrue(all(path.stat().st_mode & 0o777 == 0o600 for path in files.values()))
        self.assertEqual(json.loads(files["config.json"].read_text())["interval"], 900)
        self.assertEqual(json.loads(files["provider.json"].read_text()), {"token": "private-provider-value"})
        self.assertEqual(self.run_setup()[:2], (1, 0))
        self.assertEqual(self.run_setup("drive", label="files")[:2], (0, 4))
        self.assertEqual(self.run_setup("calendar", label="dates")[:2], (0, 4))

    def test_cancel_or_refuse_before_write(self):
        self.assertEqual(self.run_setup(tty=False)[:2], (1, 0))
        self.assertEqual(self.run_setup(label="../work")[:2], (1, 0))
        self.assertEqual(self.run_setup(save="")[:2], (0, 0))
        self.assertEqual(self.run_setup(keys=["short", "secret"])[0], 1)
        self.assertFalse(self.dest.exists())
        self.dest.symlink_to(self.home)
        self.assertEqual(self.run_setup()[:2], (1, 0))
        self.assertEqual(list(self.home.iterdir()), [self.dest])

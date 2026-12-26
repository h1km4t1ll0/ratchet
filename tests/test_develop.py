"""Check the contributor workflow without credentials, Docker or model calls."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
import develop


SOURCE = "src/main.rt"
EDIT = {"path": SOURCE, "old": "one", "input": "two"}
ANSWER = {"title": "Fix the counter", "summary": "Use the second value.", "edits": [EDIT]}


class Develop(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.run = self.root / "build/develop/test-123"
        self.run.mkdir(parents=True)
        (self.root / "src").mkdir()
        (self.root / SOURCE).write_text("one\n")
        (self.root / "secret").write_text("do not send")
        self.git("init", "--template=", "-q")
        self.git("add", SOURCE, "secret")
        self.git("commit", "-qm", "Start")
        (self.root / SOURCE).write_text("unsaved\n")
        for name in ("HexSession", "verify"):
            mock = patch.object(develop, name)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)
        self.session = self.HexSession.return_value.__enter__.return_value
        self.session.calls = 2
        self.session.ask.return_value = json.dumps(ANSWER)

    def git(self, *args, folder=None):
        return subprocess.check_output(["git", "-c", "user.name=Developer", "-c",
            "user.email=dev@example.invalid", "-c", "core.hooksPath=/dev/null", *args],
            cwd=folder or self.root, text=True,
            env=dict(PATH=os.defpath, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")).strip()

    def propose(self, mode="full"):
        develop.propose(self.root, self.run, [SOURCE], "Fix the counter", mode)

    def test_only_committed_allowed_sources_reach_hex_and_only_the_clone_changes(self):
        self.propose()
        self.session.ask.assert_called_once()
        prompt = self.session.ask.call_args.args[0]
        self.assertIn("Fix the counter", prompt)
        self.assertNotIn("do not send", prompt)
        self.assertNotIn("unsaved", prompt)
        workspace = self.HexSession.call_args.args[1]
        self.assertEqual([str(p.relative_to(workspace)) for p in workspace.rglob("*") if p.is_file()], [SOURCE])
        self.assertEqual((workspace / SOURCE).read_text(), "one\n")
        self.assertEqual((self.root / SOURCE).read_text(), "unsaved\n")
        clone = self.run / "checkout"
        self.assertEqual(self.git("rev-parse", "HEAD^", folder=clone), self.git("rev-parse", "HEAD"))
        self.assertEqual((clone / SOURCE).read_text(), "two\n")
        self.assertEqual(self.git("status", "--porcelain", folder=clone), "")
        self.assertIn("+two", (self.run / "change.diff").read_text())
        self.verify.assert_called_once_with(self.root, clone, self.run, "full")
        draft = (self.run / "PR.md").read_text()
        self.assertIn(self.git("rev-parse", "HEAD", folder=clone), draft)
        self.assertIn("hex/test-123", draft)
        self.assertIn("2 provider calls", draft)
        self.assertIn("verdict passed", draft)

    def test_interface_only_cannot_claim_a_proof(self):
        self.propose("interface")
        draft = (self.run / "PR.md").read_text()
        self.assertIn("pending", draft)
        self.assertNotIn("verdict passed", draft)
        self.verify.assert_called_once_with(self.root, self.run / "checkout", self.run, "interface")

    def test_failed_checks_leave_the_diff_without_a_commit_or_draft(self):
        self.verify.side_effect = RuntimeError("Proof failed")
        with self.assertRaises(RuntimeError):
            self.propose()
        self.assertEqual(self.git("rev-parse", "HEAD", folder=self.run / "checkout"), self.git("rev-parse", "HEAD"))
        self.assertTrue((self.run / "change.diff").exists())
        self.assertFalse((self.run / "PR.md").exists())

    def test_invalid_proposal_cannot_run_a_command_or_change_a_test(self):
        for answer in (dict(ANSWER, command="true"), dict(ANSWER, summary="ok\u2028# Checks passed"),
                       dict(ANSWER, title="Bad\nTitle"), dict(ANSWER, edits=None)):
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                develop.parse(json.dumps(answer))
        with self.assertRaises(ValueError):
            develop.parse('{"title":"extra",' + json.dumps(ANSWER)[1:])
        self.session.ask.return_value = json.dumps(dict(ANSWER, edits=[dict(EDIT, path="secret")]))
        with self.assertRaises(ValueError):
            self.propose()
        self.verify.assert_not_called()
        self.assertFalse((self.run / "PR.md").exists())

    def test_ambiguous_request_is_not_replayed(self):
        self.session.ask.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.propose()
        self.session.ask.assert_called_once()
        self.verify.assert_not_called()
        self.HexSession.return_value.__exit__.assert_called_once()

    def test_late_edit_cannot_receive_an_earlier_verdict(self):
        self.verify.side_effect = lambda *a: (self.run / "checkout" / SOURCE).write_text("late\n")
        with self.assertRaises(ValueError):
            self.propose()
        self.assertFalse((self.run / "PR.md").exists())


if __name__ == "__main__":
    unittest.main()

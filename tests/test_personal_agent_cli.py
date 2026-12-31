"""Private sync CLI dispatch with a fake supervisor and a synthetic home."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime import personal
from runtime.personal import __main__ as command, sync
from runtime.personal.client import Problem
from runtime.personal.sync_store import Store


INSTANCE = "f0123456789abcde" * 2
PRIVATE = "sensitive-fixture-text"


class BackgroundCLI(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        self.directory = self.home / "My private source"
        self.directory.mkdir(mode=0o700)
        self.path = str(self.directory)
        self.calls = []
        self.background = Mock(spec=["manage", "supervised"])
        self.background.manage.side_effect = self.dispatch
        self.background.supervised.side_effect = self.dispatch
        stack.enter_context(patch.object(personal, "sync_background", self.background, create=True))
        for forbidden in ("subprocess.run", "socket.socket", "builtins.input"):
            stub = stack.enter_context(patch(forbidden, side_effect=AssertionError("Unexpected call")))
            self.addCleanup(stub.assert_not_called)

    def dispatch(self, store, action):
        self.assertIsInstance(store, Store)
        self.calls.append((store.location(), action))
        return 7

    def invoke(self, *args, code=0, parser_exit=None):
        output = StringIO()
        with (redirect_stderr(output), redirect_stdout(output),
              patch("sys.argv", ["personal", "sync", *args])):
            if parser_exit is None:
                self.assertEqual(command.main(), code, output.getvalue())
            else:
                with self.assertRaises(SystemExit) as result:
                    command.main()
                self.assertEqual(result.exception.code, parser_exit)
        text = output.getvalue()
        for hidden in (PRIVATE, INSTANCE, self.path, "Traceback"):
            self.assertNotIn(hidden, text)
        return text

    def test_management_actions_are_distinct_from_sync_and_revocation(self):
        actions = ["preview", "install", "status", "stop", "remove"]
        with patch.object(sync, "revoke") as revoke, patch.object(sync, "status") as status:
            for action in actions:
                self.invoke("background", action, self.path, code=7)
            revoke.assert_not_called()
            status.assert_not_called()
        self.assertEqual(self.calls, [(self.directory, action) for action in actions])
        self.assertEqual(self.background.manage.call_count, len(actions))
        self.background.supervised.assert_not_called()

    def test_only_successful_interactive_macos_scan_offers_a_preview(self):
        for action, platform, tty, code, offer in (("once", "darwin", True, 0, True),
                                                  ("run", "darwin", True, 0, False),
                                                  ("once", "darwin", True, 1, False),
                                                  ("once", "linux", True, 0, False),
                                                  ("once", "darwin", False, 0, False)):
            output = StringIO()
            output.isatty = lambda: tty
            with (patch.object(sync, "worker", return_value=code), patch.object(sync.sys, "platform", platform),
                  redirect_stdout(output)):
                self.assertEqual(sync.main([action, self.path]), code)
            self.assertEqual('background preview "$store"' in output.getvalue(), offer)
            self.assertNotIn(self.path, output.getvalue())
        self.background.manage.assert_not_called()

    def test_internal_dispatch_does_not_fall_back_to_foreground_run(self):
        with patch.object(sync, "worker") as worker:
            self.invoke("supervised", self.path, INSTANCE, code=7)
            worker.assert_not_called()
        self.assertEqual(self.calls, [(self.directory, INSTANCE)])
        self.background.supervised.assert_called_once()
        self.background.manage.assert_not_called()

    def test_public_help_lists_management_only(self):
        root = self.invoke("--help", parser_exit=0)
        details = self.invoke("background", "--help", parser_exit=0)
        self.assertIn("background", root)
        self.assertIn("launchd", root)
        for action in ("preview", "install", "status", "stop", "remove"):
            self.assertIn(action, details)
        self.assertNotIn("supervised", root + details)
        self.assertEqual(self.background.mock_calls, [])

    def test_rejects_bad_syntax_without_echoing_arguments(self):
        for args in (["background"], ["background", "preview"], ["background", PRIVATE, self.path],
                     ["background", "install", self.path, "--token", PRIVATE],
                     ["background", "status", self.path, PRIVATE], ["supervised", self.path],
                     ["supervised", self.path, INSTANCE, PRIVATE], ["run", self.path, INSTANCE]):
            with self.subTest(args=args):
                self.invoke(*args, parser_exit=2)
        for instance in ("", INSTANCE[:31], INSTANCE + "0", INSTANCE.upper(), "g" * 32,
                         INSTANCE + "\n", "--token=" + PRIVATE):
            self.invoke("supervised", self.path, instance, parser_exit=2)
        self.assertEqual(self.background.mock_calls, [])

    def test_invalid_store_is_quiet_only_for_login_job(self):
        self.directory.rmdir()
        for kind in ("missing", "insecure", "link"):
            with self.subTest(kind=kind):
                if kind == "insecure":
                    self.directory.mkdir()
                    self.directory.chmod(0o755)
                elif kind == "link":
                    self.directory.rmdir()
                    self.directory.symlink_to(self.home, target_is_directory=True)
                self.assertEqual(self.invoke("supervised", self.path, INSTANCE), "")
                self.invoke("background", "status", self.path, code=1)
        self.assertEqual(self.background.mock_calls, [])

    def test_lost_store_during_supervision_exits_without_restarting(self):
        self.background.supervised.side_effect = Problem(PRIVATE)
        self.assertEqual(self.invoke("supervised", self.path, INSTANCE), "")
        self.background.supervised.assert_called_once()

    def test_unexpected_error_is_redacted(self):
        self.background.manage.side_effect = RuntimeError(PRIVATE)
        self.assertIn("Sync failed", self.invoke("background", "status", self.path, code=1))

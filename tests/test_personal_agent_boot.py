"""Run the generated login preflight in memory, stopping at the checkout import."""

from contextlib import ExitStack
import os
from pathlib import Path
import plistlib
import runpy
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from runtime.personal import sync, sync_agent_identity as identity, sync_agent_job as job
from runtime.personal.sync_api import config
from runtime.personal.sync_store import Store


INSTANCE = "f1" * 16


class AgentBoot(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        for name in ("subprocess.Popen", "socket.socket", "os.system"):
            stack.enter_context(patch(name, side_effect=AssertionError("Unexpected external access")))
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.root = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        self.workspace = self.root / "Checkout ' & $(fixture)"
        self.directory = self.root / 'Source "; [*] <fixture> #'
        self.python = self.root / "Python & fixture"
        self.workspace.mkdir(mode=0o700)
        self.directory.mkdir(mode=0o700)
        self.python.write_bytes(b"fixture")
        self.python.chmod(0o700)
        stack.enter_context(patch.object(identity, "_workspace", return_value=self.workspace))
        stack.enter_context(patch.object(sys, "executable", str(self.python)))
        cfg = config(dict(tenant="studio", username="tester", port=17341, service="drive", identifier="fixture-id"))
        record = dict(config=cfg, source="a" * 64, account="b" * 64, running=True,
                      consent="10000000-0000-4000-8000-000000000001")
        with Store(self.directory) as store:
            store.write("config.json", cfg)
            store.write("grant.json", record)
            registration = identity.identity(store, record, INSTANCE)
        raw = job.encoded(registration)
        for hidden in (record["consent"], record["source"], record["account"], cfg["identifier"], registration["grant"]):
            self.assertNotIn(hidden.encode(), raw)
        self.plan = plistlib.loads(raw)
        self.args = self.plan["ProgramArguments"]
        self.program = compile(self.args[5], "<synthetic login preflight>", "exec")

    def boot(self, *, allowed=False):
        # Python -c puts "-c" at argv[0]. Do not execute even a synthetic checkout.
        with (patch.object(sys, "argv", ["-c", *self.args[6:]]), patch.object(sys, "path", []),
              patch.object(runpy, "run_module") as main):
            if not allowed:
                with self.assertRaises(SystemExit) as stopped:
                    exec(self.program, {})
                self.assertEqual(stopped.exception.code, 0)
                main.assert_not_called()
                self.assertEqual(sys.path, [])
                return
            exec(self.program, {})
            main.assert_called_once_with("runtime.personal", run_name="__main__")
            self.assertEqual(sys.path, [str(self.workspace)])
            self.assertEqual(sys.argv, ["-c", "sync", "supervised", str(self.directory), INSTANCE])
            parsed = sync._arguments(sys.argv[2:])
            self.assertEqual((parsed.action, parsed.directory, parsed.instance),
                             ("supervised", str(self.directory), INSTANCE))

    def test_isolated_program_passes_paths_as_distinct_literal_arguments(self):
        self.assertEqual(self.plan["WorkingDirectory"], "/")
        self.assertEqual(self.plan["Umask"], 0o077)
        self.assertEqual(self.plan["Program"], str(self.python))
        self.assertEqual(self.args[:5], [str(self.python), "-I", "-B", "-S", "-c"])
        self.assertNotIn(str(self.root), self.args[5])
        self.boot(allowed=True)

    def test_missing_replaced_and_symlinked_directories_exit_before_import(self):
        for folder in (self.directory, self.workspace):
            with self.subTest(folder=folder.name):
                moved = self.root / "moved"
                folder.rename(moved)
                self.boot()
                folder.mkdir(mode=0o700)
                self.boot()
                folder.rmdir()
                folder.symlink_to(moved, target_is_directory=True)
                self.boot()
                folder.unlink()
                moved.rename(folder)

    def test_missing_and_replaced_interpreter_exit_before_import(self):
        moved = self.root / "original-python"
        self.python.rename(moved)
        self.boot()
        self.python.write_bytes(moved.read_bytes())
        self.python.chmod(0o700)
        self.boot()

    def test_changed_size_at_same_inode_and_mtime_exits_before_import(self):
        before = self.python.stat()
        self.python.write_bytes(b"changed fixture")
        os.utime(self.python, ns=(before.st_atime_ns, before.st_mtime_ns))
        self.boot()

    def test_same_size_rewrite_with_new_mtime_exits_before_import(self):
        before = self.python.stat()
        self.python.write_bytes(b"changed")
        os.utime(self.python, ns=(before.st_atime_ns, before.st_mtime_ns + 2_000_000_000))
        self.assertEqual(self.python.stat().st_size, before.st_size)
        self.boot()

    def test_metadata_only_change_does_not_disable_a_valid_job(self):
        # A harmless mode update changes ctime without changing the executable.
        self.python.chmod(0o500)
        self.boot(allowed=True)

    def test_changed_login_or_unsafe_permissions_exit_before_import(self):
        with patch.object(os, "geteuid", return_value=os.getuid() + 1):
            self.boot()
        for folder, mode in ((self.directory, 0o750), (self.workspace, 0o770)):
            with self.subTest(folder=folder.name):
                folder.chmod(mode)
                self.boot()
                folder.chmod(0o700)

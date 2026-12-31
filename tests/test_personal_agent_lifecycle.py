"""Exercise the actual CLI, private store and plist against a synthetic login session."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import plistlib
import shlex
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from runtime.personal import sync, sync_agent_consent, sync_agent_identity, sync_launchctl
from runtime.personal.client import Problem
from runtime.personal.sync_api import config
from runtime.personal.sync_store import Store


GRANT = "10000000-0000-4000-8000-000000000001"
NEW = "20000000-0000-4000-8000-000000000002"
SECRET = "synthetic-private-diagnostic"


class Terminal(StringIO):
    def isatty(self):
        return True


class LoginSession:
    """Persist exactly the arguments launchd received, independently of later edits to the plist."""

    def __init__(self, path, uid):
        self.path = path
        self.uid = uid
        self.domain = f"gui/{uid}"
        self.target = self.domain + "/" + path.stem
        self.loaded_path = str(path)
        self.args = None
        self.program = None
        self.kind = "LaunchAgent"
        self.running = True
        self.last_exit = None
        self.timeout = None
        self.unavailable = False
        self.changes = []
        self.unexpected = []
        self.on_inspect = None
        self.at_bootstrap = None
        self.after_bootstrap = None

    def inspect(self):
        if self.on_inspect:
            self.on_inspect()
        if self.unavailable:
            return subprocess.CompletedProcess([], 78, b"", SECRET.encode())
        if self.args is None:
            absent = f'Could not find service "{self.path.stem}" in domain for user gui: {self.uid}'
            return subprocess.CompletedProcess([], 113, b"", absent.encode())
        lines = [self.target + " = {", f"\tpath = {self.loaded_path}", f"\ttype = {self.kind}",
                 f"\tprogram = {self.program or self.args[0]}", "\targuments = {"]
        lines.extend("\t\t" + value for value in self.args)
        lines.extend(["\t}", "\tenvironment = {", "\t\tOTHER => " + SECRET, "\t}"])
        lines.extend(["\tstate = running", "\tpid = 417"] if self.running else ["\tstate = waiting"])
        if self.last_exit is not None:
            lines.append(f"\tlast exit code = {self.last_exit}")
        return subprocess.CompletedProcess([], 0, "\n".join([*lines, "}", ""]).encode(), b"")

    def run(self, cmd, **kwargs):
        if cmd == ["/bin/launchctl", "print", self.target]:
            return self.inspect()
        for verb, target in (("bootstrap", [self.domain, str(self.path)]), ("bootout", [self.target])):
            if cmd == ["/bin/launchctl", verb, *target]:
                self.changes.append(verb)
                if verb == "bootstrap":
                    self.at_bootstrap()
                    self.args = plistlib.loads(self.path.read_bytes())["ProgramArguments"]
                    if self.after_bootstrap:
                        self.after_bootstrap()
                else:
                    self.args = None
                if self.timeout == verb:
                    self.unavailable = True
                    raise subprocess.TimeoutExpired(cmd, 5, stderr=SECRET.encode())
                return subprocess.CompletedProcess([], 0, b"", b"")
        self.unexpected.append(cmd)
        raise AssertionError("Unexpected process or target")


class AgentFixture(TestCase):
    folder = "My source & files"

    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build))) / "Test Home"
        self.home.mkdir(mode=0o700)
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        stack.enter_context(patch.object(sync_launchctl.sys, "platform", "darwin"))
        self.directory = self.home / self.folder
        self.directory.mkdir(mode=0o700)
        self.path = self.home / "Library" / "LaunchAgents" / (sync_agent_identity.label(self.directory) + ".plist")
        self.active = self.directory / "agent.json"
        self.pending = self.directory / "agent-pending.json"
        uid = os.getuid() or 617
        if not os.getuid():
            # Only the fake desktop domain needs a non-root UID in a root CI container.
            desktop = SimpleNamespace(getuid=lambda: uid, geteuid=lambda: uid)
            stack.enter_context(patch.object(sync_launchctl, "os", desktop))
        self.login = LoginSession(self.path, uid)
        self.login.at_bootstrap = self.record_bootstrap
        self.bootstrap = None
        self.process = stack.enter_context(patch.object(sync_launchctl.subprocess, "run", side_effect=self.login.run))
        for name in ("subprocess.Popen", "socket.socket"):
            guard = stack.enter_context(patch(name, side_effect=AssertionError("External access")))
            self.addCleanup(guard.assert_not_called)
        self.addCleanup(self.assertEqual, self.login.unexpected, [])
        self.verify = stack.enter_context(patch.object(sync_agent_consent, "verify", autospec=True))
        cfg = config(dict(tenant="studio", username="tester", port=17341,
                          service="drive", identifier="fixture-folder", interval=1200))
        self.record = dict(config=cfg, source="a" * 64, account="b" * 64, consent=GRANT, running=True)
        self.files = {"config.json": cfg, "grant.json": self.record,
                      "state.json": dict(consent=GRANT, result="ok", failures=0, next=1800000900),
                      "provider.json": dict(refresh_token=SECRET), "ratchet.json": dict(password=SECRET)}
        self.populate()
        self.original = self.contents()

    def populate(self):
        with Store(self.directory) as store:
            for name, value in self.files.items():
                store.write(name, value)

    def contents(self):
        return {name: (self.directory / name).read_bytes() for name in self.files}

    def snapshot(self):
        return {p.relative_to(self.home): (p.stat().st_ino, p.stat().st_mtime_ns, p.read_bytes() if p.is_file() else None)
                for p in self.home.rglob("*")}

    def record_bootstrap(self):
        self.bootstrap = (self.verify.call_count, self.active.exists(), self.pending.read_bytes())

    def cli(self, action, answer=None, *, code=0, on_prompt=None, tty=True):
        before = self.snapshot(), list(self.login.changes), self.verify.call_count
        out, err = Terminal(), Terminal()
        prompts = []

        def confirm(prompt):
            prompts.append((prompt, out.getvalue(), (self.snapshot(), list(self.login.changes), self.verify.call_count)))
            if on_prompt:
                on_prompt()
            return answer

        with (patch("sys.stdin", Terminal() if tty else StringIO()), redirect_stdout(out), redirect_stderr(err),
              patch("builtins.input", side_effect=confirm)):
            result = sync.main(["background", action, str(self.directory)])
        text = out.getvalue() + err.getvalue()
        self.assertEqual(result, code, text)
        self.assertEqual(len(prompts), int(answer is not None), text)
        if prompts:
            prompt, preview, at_confirmation = prompts[0]
            self.assertIn("INSTALL" if action == "install" else "STOP", prompt)
            self.assertEqual(at_confirmation, before)
            self.assertIn(str(self.path), preview)
            if action == "install":
                self.plan(preview)
            text += prompt
        for hidden in (GRANT, NEW, SECRET, self.record["source"], self.record["account"], "fixture-folder", "Traceback"):
            self.assertNotIn(hidden, text)
        return out.getvalue()

    def plan(self, text):
        self.assertIn(f"Domain {self.login.domain} · file {self.path}", text)
        self.assertIn("drive · source aaaaaaaa", text)
        self.assertIn("1200 seconds", text)
        job, _ = json.JSONDecoder().raw_decode(text.split("Exact job definition\n", 1)[1])
        self.assertEqual(job["Label"], self.path.stem)
        self.assertIs(job["RunAtLoad"], True)
        self.assertEqual(job["KeepAlive"], {"SuccessfulExit": False})
        self.assertEqual(job["ProgramArguments"][-4:-1], ["sync", "supervised", str(self.directory)])
        self.assertRegex(job["ProgramArguments"][-1], "^[0-9a-f]{32}$")
        return job

    def status(self, expected):
        before = self.snapshot(), list(self.login.changes), self.verify.call_count
        receipt = json.loads(self.cli("status"))
        self.assertEqual(receipt["state"], expected)
        self.assertIs(receipt["startup"], self.path.is_file())
        self.assertIs(receipt["loaded"], self.login.args is not None)
        self.assertEqual(receipt.get("pid"), 417 if expected == "running" else None)
        self.assertEqual((self.snapshot(), self.login.changes, self.verify.call_count), before)

    def install(self):
        job = self.plan(self.cli("install", "INSTALL"))
        self.verify.assert_called_once()
        self.assertEqual(self.verify.call_args.args[1], self.record)
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.assertEqual(plistlib.loads(self.path.read_bytes()), job)
        self.assertEqual(self.login.args, job["ProgramArguments"])
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.bootstrap, (1, False, self.active.read_bytes()))
        self.assertFalse(self.pending.exists())
        with Store(self.directory) as store:
            reg = store.read("agent.json")
            self.assertTrue(sync_agent_identity.active(store, reg, self.record))
            self.assertEqual(reg["instance"], self.login.args[-1])
        self.assertEqual(self.contents(), self.original)

    def assert_clean(self):
        for path in (self.active, self.pending, self.path):
            self.assertFalse(path.exists(), path.name)
        self.assertIsNone(self.login.args)
        self.status("absent")


class AgentLifecycle(AgentFixture):
    def test_preview_cancel_and_noninteractive_install_are_read_only(self):
        before = self.snapshot()
        self.status("absent")
        self.plan(self.cli("preview"))
        self.plan(self.cli("install", "install"))
        self.cli("install", code=1, tty=False)
        self.assertEqual(self.snapshot(), before)
        self.verify.assert_not_called()
        self.assertEqual(self.login.changes, [])

    def test_install_status_cancel_stop_and_remove_preserve_the_grant(self):
        self.install()
        self.status("running")
        self.login.running = False
        self.status("loaded")
        before = self.snapshot()
        self.cli("stop", "STOP ")
        self.cli("remove", code=1, tty=False)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.cli("remove", "STOP")
        self.assert_clean()
        self.assertEqual(self.login.changes, ["bootstrap", "bootout"])
        self.verify.assert_called_once()
        self.assertEqual(self.contents(), self.original)

    def test_diagnostics_distinguish_loaded_from_running_without_disclosing_raw_output(self):
        self.install()
        self.login.running = False
        self.login.last_exit = 78
        waiting = json.loads(self.cli("status"))
        self.assertEqual((waiting["state"], waiting["lastExitCode"]), ("loaded", 78))
        self.assertNotIn("pid", waiting)
        self.assertIn('sync status "$store"', waiting["recovery"])
        self.login.last_exit = SECRET
        self.assertNotIn("lastExitCode", json.loads(self.cli("status")))
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.verify.assert_called_once()

    def test_unloaded_registration_can_be_removed_offline(self):
        self.install()
        self.login.args = None
        self.status("unloaded")
        self.cli("stop", "STOP")
        self.assert_clean()
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.assertEqual(self.contents(), self.original)

    def test_stop_verified_live_job_after_startup_file_disappears(self):
        self.install()
        self.path.unlink()
        self.status("interrupted")
        self.cli("stop", "STOP")
        self.assert_clean()
        self.assertEqual(self.login.changes, ["bootstrap", "bootout"])
        self.assertEqual(self.contents(), self.original)

    def test_stale_registration_does_not_adopt_a_new_grant(self):
        self.install()
        with Store(self.directory) as store:
            store.write("grant.json", dict(self.record, consent=NEW))
            store.write("state.json", dict(self.files["state.json"], consent=NEW))
        replacement = self.contents()
        self.status("stale")
        self.cli("stop", "STOP")
        self.assert_clean()
        self.assertEqual(self.contents(), replacement)
        self.assertEqual(self.login.changes, ["bootstrap", "bootout"])

    def test_foreign_label_or_plist_does_not_belong_to_this_directory(self):
        self.login.args = ["/foreign/program", SECRET]
        self.login.loaded_path = str(self.home / "other.plist")
        self.cli("install", code=1)
        self.cli("stop", code=1)
        self.login.args = None
        self.path.parent.mkdir(parents=True, mode=0o700)
        foreign = plistlib.dumps(dict(Label=self.path.stem, ProgramArguments=["/other/program", SECRET]))
        self.path.write_bytes(foreign)
        self.path.chmod(0o600)
        self.cli("install", code=1)
        self.cli("remove", code=1)
        self.assertEqual(self.path.read_bytes(), foreign)
        self.assertEqual(self.login.changes, [])
        self.verify.assert_not_called()

    def test_same_label_with_foreign_live_path_or_arguments_cannot_be_stopped(self):
        self.install()
        installed = self.path.read_bytes()
        original = self.login.args
        self.login.loaded_path = str(self.home / "unrelated.plist")
        self.cli("stop", code=1)
        self.login.loaded_path = str(self.path)
        self.login.args = [*original[:-1], "f" * 32]
        self.cli("remove", code=1)
        self.assertEqual(self.path.read_bytes(), installed)
        self.assertEqual(self.login.changes, ["bootstrap"])

    def test_exact_arguments_cannot_substitute_for_program_and_type(self):
        self.install()
        original = self.snapshot()
        self.login.program = "/foreign/" + SECRET
        self.cli("stop", code=1)
        self.login.program = None
        self.login.kind = "LaunchDaemon"
        self.cli("status", code=1)
        self.cli("stop", code=1)
        self.assertEqual(self.snapshot(), original)
        self.assertEqual(self.login.changes, ["bootstrap"])

    def test_worker_may_exit_after_the_stop_fence_is_written(self):
        self.install()

        def finish():
            if self.pending.exists() and not self.active.exists():
                self.login.running = False

        self.login.on_inspect = finish
        self.cli("stop", "STOP")
        self.assertFalse(self.login.running)
        self.assert_clean()
        self.assertEqual(self.login.changes, ["bootstrap", "bootout"])

    def test_replacement_during_stop_confirmation_is_left_untouched(self):
        self.install()
        changed = plistlib.dumps(dict(Label=self.path.stem, ProgramArguments=["/unrelated", SECRET]))
        self.cli("stop", "STOP", code=1, on_prompt=lambda: self.path.write_bytes(changed))
        self.assertEqual(self.path.read_bytes(), changed)
        self.assertEqual(self.login.changes, ["bootstrap"])

    def test_live_job_changed_during_confirmation_is_not_unloaded(self):
        self.install()
        original = self.snapshot()
        self.cli("stop", "STOP", code=1, on_prompt=lambda: self.login.args.append(SECRET))
        self.assertEqual(self.login.args[-1], SECRET)
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.assertEqual(self.snapshot(), original)

    def test_grant_changed_during_install_confirmation_is_not_verified(self):
        def replace():
            with Store(self.directory) as store:
                store.write("grant.json", dict(self.record, consent=NEW))
                store.write("state.json", dict(self.files["state.json"], consent=NEW))

        self.cli("install", "INSTALL", code=1, on_prompt=replace)
        self.verify.assert_not_called()
        self.assertEqual(self.login.changes, [])
        self.assert_clean()

    def test_same_named_replacement_store_after_verification_cannot_start(self):
        moved = self.home / "moved"

        def replace(*_):
            self.directory.rename(moved)
            self.directory.mkdir(mode=0o700)
            self.populate()

        self.verify.side_effect = replace
        self.cli("install", "INSTALL", code=1)
        self.verify.assert_called_once()
        self.assertTrue(moved.is_dir())
        self.assertFalse((moved / "agent.json").exists())
        self.assertEqual(self.login.changes, [])
        self.assert_clean()

    def test_denied_verification_never_publishes_any_registration(self):
        self.verify.side_effect = Problem("Consent changed.")
        self.cli("install", "INSTALL", code=1)
        self.verify.assert_called_once()
        self.assertEqual(self.login.changes, [])
        self.assert_clean()

    def test_ambiguous_bootstrap_leaves_only_an_inert_receipt_for_cleanup(self):
        self.login.timeout = "bootstrap"
        self.cli("install", "INSTALL", code=1)
        self.assertFalse(self.active.exists())
        self.assertTrue(self.pending.exists())
        self.assertEqual(self.login.args, plistlib.loads(self.path.read_bytes())["ProgramArguments"])
        self.cli("status", code=1)
        self.login.unavailable = False
        self.status("interrupted")
        self.cli("install", code=1)
        self.cli("stop", "STOP")
        self.assert_clean()
        self.assertEqual(self.login.changes, ["bootstrap", "bootout"])
        self.assertEqual(self.contents(), self.original)

    def test_successful_bootstrap_with_unexpected_arguments_never_activates(self):
        self.login.after_bootstrap = lambda: self.login.args.append(SECRET)
        self.cli("install", "INSTALL", code=1)
        self.assertFalse(self.active.exists())
        self.assertTrue(self.pending.exists())
        self.assertEqual(self.login.args[-1], SECRET)
        self.cli("status", code=1)
        self.cli("stop", code=1)
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.assertEqual(self.contents(), self.original)

    def test_file_swapped_during_final_supervisor_lookup_is_never_bootstrapped(self):
        changed = plistlib.dumps(dict(Label=self.path.stem, ProgramArguments=["/unrelated", SECRET]))

        def replace():
            if self.pending.exists() and self.path.exists() and self.login.args is None:
                self.path.write_bytes(changed)
                self.login.on_inspect = None

        self.login.on_inspect = replace
        self.cli("install", "INSTALL", code=1)
        self.assertEqual(self.path.read_bytes(), changed)
        self.assertFalse(self.active.exists())
        self.assertEqual(self.login.changes, [])

    def test_uncertain_bootout_is_safe_to_retry_without_unloading_another_job(self):
        self.install()
        self.login.timeout = "bootout"
        self.cli("stop", "STOP", code=1)
        self.assertFalse(self.active.exists())
        self.assertTrue(self.pending.exists())
        self.login.unavailable = False
        self.status("interrupted")
        self.cli("remove", "STOP")
        self.assert_clean()
        self.assertEqual(self.login.changes, ["bootstrap", "bootout"])
        self.assertEqual(self.contents(), self.original)


class LocateAgent(AgentFixture):
    folder = ".ratchet-sync-work"

    def invoke(self, *args):
        output = Terminal()
        with (redirect_stdout(output), redirect_stderr(output), patch("builtins.input") as prompt):
            self.assertEqual(sync.main(list(args)), 0, output.getvalue())
        prompt.assert_not_called()
        return output.getvalue()

    def locate(self):
        before = self.snapshot(), self.process.call_count
        text = self.invoke("locate", self.record["source"][:8])
        self.assertEqual((self.snapshot(), self.process.call_count), before)
        for hidden in (GRANT, SECRET, str(self.home), self.record["source"], self.record["account"], "fixture-folder"):
            self.assertNotIn(hidden, text)
        lines = [line for line in text.splitlines() if "./ratchet" in line]
        for line in lines:
            self.assertTrue(line.endswith(' "$HOME/.ratchet-sync-work"'), line)
        expected = [("./ratchet", "personal", "sync", *action, "$HOME/.ratchet-sync-work")
                    for action in (("status",), ("background", "status"), ("background", "preview"))]
        self.assertCountEqual([tuple(shlex.split(line)) for line in lines], expected)

    def test_located_commands_follow_revocation_even_while_the_login_job_is_running(self):
        self.install()
        # Dispatch known CLI arguments directly. Never evaluate locator output in a shell.
        with patch.object(sync, "session", autospec=True) as session:
            local = session.return_value.__enter__.return_value
            local.sync.return_value = dict(consent=GRANT, enabled=True, count=2, checked=1800000000000)
            self.locate()
            self.status("running")
            self.plan(self.cli("preview"))
            session.assert_not_called()
            self.assertEqual(json.loads(self.invoke("status", str(self.directory)))["local"], "enabled")
            local.sync.assert_called_once_with("status", self.record["source"], "drive")
            self.invoke("stop", str(self.directory))
            local.sync.assert_called_with("stop", self.record["source"], "drive", consent=GRANT)
            local.sync.return_value = dict(local.sync.return_value, enabled=False)
            session.reset_mock()
            revoked = self.snapshot()
            self.locate()
            self.status("stale")
            self.assertNotIn("Exact job definition", self.cli("preview", code=1))
            session.assert_not_called()
            result = json.loads(self.invoke("status", str(self.directory)))
            self.assertEqual((result["local"], result["worker"]), ("off", "off"))
            local.sync.assert_called_once_with("status", self.record["source"], "drive")
            self.assertEqual(self.snapshot(), revoked)
        self.assertEqual(self.login.changes, ["bootstrap"])
        self.verify.assert_called_once()

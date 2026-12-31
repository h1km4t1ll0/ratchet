"""Drive the foreground computer command with synthetic terminal and Docker pipes."""

import base64
import fcntl
import io
import json
import os
from pathlib import Path
import runpy
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from computer_cli_events import Timeline
SITE = "https://fixture.test"
PAGE = {"url": SITE + "/guide/page", "top": 417}
PIN = "1.1.1.1"
BUNDLE = ("browser.mjs", "browser-agent.mjs", "browser-network.mjs")
PROFILE_BUNDLE = ("browser-profile.mjs", "browser-capsule.mjs")
PROFILE = ("browser", SITE, "--profile", "work")
SAVE = ("/save-exit", "/confirm save-exit")
GRANT = "a" * 24
LOCAL = {"grant": "", "until": 0}
APPROVED = 'Snapshot s1 · scroll 0/0\nPage "approved"\nVisible text ""'
LOCAL_PAGE = 'Snapshot s2 · scroll 0/0\nPage "local only"\nVisible text ""'
PASSPHRASE = "synthetic local phrase"
KEY = b"k" * 32
SEALED = base64.b64encode(b"opaque fixture bytes" * 3).decode()


def writes(process):
    return [call.args[0].strip() for call in process.stdin.write.call_args_list]


class ComputerHarness(unittest.TestCase):
    def setUp(self):
        (ROOT / "build").mkdir(exist_ok=True)
        temporary = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.home = self.root / "home"
        self.home.mkdir()
        self.store = self.home / ".ratchet-checkpoints"
        self.vault = self.home / ".ratchet-profiles"
        self.script = self.root / "scripts/computer"
        self.script.parent.mkdir()
        shutil.copyfile(ROOT / "scripts/computer", self.script)
        runtime = self.root / "runtime/computer"
        runtime.mkdir(parents=True)
        for name in ("browser_origin.py", "browser_control.py", "browser_checkpoint.py",
                     "browser_view.py", "view.html", "view.js", "view.css",
                     "browser_session.py", "browser_vault.py", *PROFILE_BUNDLE,
                     "package.json", "package-lock.json", "runtime.sh", *BUNDLE):
            shutil.copyfile(ROOT / "runtime/computer" / name, runtime / name)

    def invoke(self, *args, events=(), replies=(), tty=(True, True, True), tenant="blue", dns=(PIN,),
               status=None, passwords=(PASSPHRASE, PASSPHRASE), greeting="ready", exit_code=0,
               endpoint="unix:///run/docker.sock", docker_env=None, hello=None, tokens=None):
        # Strings are keystrokes, dictionaries are broker requests. After the
        # scripted events, select the broker's EOF to terminate the pairing.
        broker = self.broker = Mock()
        adapter = self.adapter = Mock()
        timeline = Timeline(events, broker, adapter, greeting, replies, exit_code, hello or {"ping": True})
        terminal = timeline.terminal
        output = io.StringIO()
        errors = io.StringIO()
        terminal.isatty = lambda: tty[0]
        output.isatty = lambda: tty[1]
        errors.isatty = lambda: tty[2]
        self.prompt = Mock(side_effect=passwords)
        self.derive = Mock(return_value=KEY)
        self.lookup = Mock(return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in dns])
        self.install = Mock()
        self.launch = Mock(side_effect=[adapter, broker])
        viewer_module = Mock()
        self.view = viewer_module.View
        self.view.return_value.url = "http://127.0.0.1:1234/#private-view"
        env = {"HOME": str(self.home), "RATCHET_TENANT": tenant, **(docker_env or {})}
        self.context = Mock(return_value=endpoint + "\n")
        # A numeric event simulates idle time without a ping.
        clock = timeline.clock if "--profile" in args else range(1_000_000_000, 10_000_000_000, 100_000_000)
        before = Path.cwd()
        exit_message = None
        try:
            with patch.dict(os.environ, env, clear=True), patch.dict(sys.modules, browser_view=viewer_module), \
                    patch.object(sys, "stderr", errors), patch("getpass.getpass", self.prompt), \
                    patch("hashlib.scrypt", self.derive, create=True), \
                    patch("threading.Thread"), patch("time.time_ns", side_effect=clock), \
                    patch("secrets.token_hex", return_value=GRANT, side_effect=tokens), \
                    patch.object(sys, "path", sys.path.copy()), patch.object(sys, "stdin", terminal), \
                    patch.object(sys, "stdout", output), patch.object(sys, "argv", [str(self.script), *args]), \
                    patch("socket.getaddrinfo", self.lookup), patch("subprocess.run", self.install), \
                    patch("subprocess.check_output", self.context), \
                    patch("subprocess.Popen", self.launch), patch("select.select", side_effect=timeline.ready):
                for name in ("browser_origin", "browser_control", "browser_checkpoint",
                             "browser_session", "browser_vault"):
                    sys.modules.pop(name, None)
                with timeline.vault_checks(self.root / "runtime/computer"):
                    if status is None:
                        runpy.run_path(str(self.script))
                    else:
                        with self.assertRaises(SystemExit) as stopped:
                            runpy.run_path(str(self.script))
                if status is not None:
                    exit_message = stopped.exception.code
                    if status == 0:
                        self.assertEqual(exit_message, 0)
                    else:
                        self.assertIn(status, str(exit_message))
        finally:
            os.chdir(before)
        visible = (output.getvalue(), errors.getvalue(), exit_message, self.launch.call_args_list,
                   self.install.call_args_list, writes(broker))
        self.errors = errors.getvalue()
        for secret in (PASSPHRASE, base64.b64encode(KEY).decode(), SEALED):
            self.assertNotIn(secret, str(visible))
        self.assertNotIn(PASSPHRASE, str(writes(adapter)))
        return output.getvalue()

    def assert_no_contact(self):
        self.lookup.assert_not_called()
        self.context.assert_not_called()
        self.install.assert_not_called()
        self.launch.assert_not_called()

    def check_pair(self, network):
        worker, broker = [list(call.args[0]) for call in self.launch.call_args_list]
        if "--profile" in worker:
            for cmd in (worker, broker):
                self.assertEqual(cmd.pop(1), "--host=unix:///run/docker.sock")
            self.assertIn("--ulimit=core=0", worker)
            self.assertRegex(broker[-1], r"Chromium profile · https://fixture.test · [0-9a-f]{8}$")
        self.assertEqual(worker[:2], ["docker", "run"])
        for flag in ("--rm", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
                     "--log-driver=none", "HOME=/tmp"):
            self.assertIn(flag, worker)
        self.assertEqual(worker[worker.index("--network") + 1], network)
        self.assertEqual(worker[worker.index("--user") + 1], "1000:1000")
        mounts = [worker[i + 1] for i, flag in enumerate(worker) if flag == "-v"]
        bundle = self.root / ".toolchain/computer"
        self.assertEqual(mounts, [str(bundle) + ":/opt/hex:ro"])
        for name in BUNDLE + (PROFILE_BUNDLE if "--profile" in worker else ()):
            self.assertEqual((bundle / name).read_bytes(), (self.root / "runtime/computer" / name).read_bytes())
        self.assertFalse(any(flag.startswith(("--mount", "--volume", "--privileged")) for flag in worker))
        self.assertEqual(broker[:4], ["docker", "compose", "exec", "-T"])
        self.assertIn("RATCHET_TENANT=blue", broker)
        self.assertEqual(broker[-3:-1], ["bridge", "browser"])
        for command in (worker, broker):
            self.assertNotIn(str(self.home), str(command))
            self.assertNotIn(PAGE["url"], str(command))
        for child in (self.adapter, self.broker):
            child.stdin.close.assert_called_once()
            child.wait.assert_called_once()
        return worker[worker.index("browser.mjs") + 1:]


class BrowserCLI(ComputerHarness):
    def test_default_browser_is_offline_and_ephemeral(self):
        out = self.invoke("browser", tty=(False, False, False), events=[{"input": "inspect"}],
                          replies=[{"text": "Snapshot s1 · welcome"}])
        self.assertIn("Chromium · offline", out)
        self.lookup.assert_not_called()
        self.assertEqual([call.args[0][0] for call in self.install.call_args_list], ["npm"])
        self.assertEqual(self.check_pair("none"), ["", ""])
        self.assertEqual(json.loads(writes(self.broker)[1]), {"text": "Snapshot s1 · welcome"})
        self.assertFalse(self.store.exists())
        self.assertFalse(self.vault.exists())
        for name in PROFILE_BUNDLE:
            self.assertFalse((self.root / ".toolchain/computer" / name).exists())
        self.prompt.assert_not_called()
        self.derive.assert_not_called()

    def test_reject_mixed_dns_before_install_or_pairing(self):
        self.invoke("browser", SITE, "--checkpoint", dns=(PIN, "127.0.0.1"), status="public IPv4")
        self.lookup.assert_called_once_with("fixture.test.", 443, socket.AF_INET)
        self.install.assert_not_called()
        self.launch.assert_not_called()
        self.assertFalse(self.store.exists())

    def test_checkpoint_requires_local_consent(self):
        out = self.invoke("browser", SITE, "--checkpoint", events=[
            {"input": "inspect"}, "/save", {"input": "/confirm save"}, "/cancel", "/confirm save",
        ], replies=[PAGE])
        self.assertIn(PAGE["url"], out)
        self.assertIn("/confirm save", out)
        self.assertEqual([json.loads(r) for r in writes(self.broker)[1:]], [{"text": "@handoff"}] * 2)
        self.assertEqual([json.loads(r) for r in writes(self.adapter)], [{"checkpoint": "capture"}])
        self.assertFalse(self.store.exists())

    def test_existing_checkpoint_is_invisible_without_opt_in_or_in_another_tenant(self):
        self.invoke("browser", SITE, "--checkpoint", events=["/save", "/confirm save"], replies=[PAGE, PAGE])
        out = self.invoke("browser", SITE, events=["/takeover", "/restore", "/confirm restore"],
                          replies=[{"text": "Snapshot s1 · temporary"}])
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN])
        self.assertNotIn(PAGE["url"], out)
        self.assertEqual([json.loads(r) for r in writes(self.adapter)], [{"input": "inspect", "snapshot": ""}])
        out = self.invoke("browser", SITE, "--checkpoint", tenant="other", events=["/restore", "/confirm restore"])
        self.assertNotIn(PAGE["url"], out)
        self.assertEqual(writes(self.adapter), [])

    def test_save_fresh_pairing_restore_and_local_deletion(self):
        out = self.invoke("browser", "--checkpoint", SITE + "/", events=["/save", "/confirm save"],
                          replies=[PAGE, PAGE])
        self.lookup.assert_called_once_with("fixture.test.", 443, socket.AF_INET)
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN, "--checkpoint"])
        self.assertIn("Checkpoint saved", out)
        self.assertEqual(writes(self.broker), ["ok"])
        path, = self.store.iterdir()
        self.assertEqual(json.loads(path.read_text())["position"], PAGE)

        out = self.invoke("browser", SITE, "--checkpoint", events=["/restore", "/cancel"])
        self.assertIn(PAGE["url"], out)
        self.assertEqual(writes(self.adapter), [])
        out = self.invoke("browser", SITE, "--checkpoint", events=[
            "/restore", "/confirm restore", {"input": "observe"}, "/resume",
            {"id": "1001", "expires": 4001, "input": "inspect"},
        ], replies=[{"text": "Snapshot s1 · local only"}, {"text": "Snapshot s2 · approved"}])
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN, "--checkpoint"])
        self.assertIn("local only", out)
        self.assertEqual([json.loads(r) for r in writes(self.adapter)], [
            {"checkpoint": "restore", **PAGE}, {"input": "inspect", "snapshot": ""},
        ])
        self.assertEqual([json.loads(r) for r in writes(self.broker)[1:]], [
            {"text": "@handoff"}, {"text": "Snapshot s2 · approved"},
        ])

        for tenant, expected in (("other", "No checkpoint found"), ("blue", "Checkpoint deleted"),
                                 ("blue", "No checkpoint found")):
            out = self.invoke("browser", SITE, "--forget-checkpoint", tty=(False, False, False),
                              tenant=tenant, status=0)
            self.assert_no_contact()
            self.assertIn(expected, out)
            self.assertNotIn(PAGE["url"], out)
        self.assertEqual(list(self.store.iterdir()), [])

    def test_private_view_tracks_terminal_and_agent_handoff(self):
        out = self.invoke("browser", "--watch", SITE, "--checkpoint", events=[
            "/resume", {"id": "1001", "expires": 4001, "input": "handoff"}, "/resume", "/takeover",
        ], replies=[{"text": "Snapshot s1 · local page"}])
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN, "--checkpoint", "--watch"])
        self.assertEqual(self.launch.call_args_list[0].kwargs["stderr"], subprocess.PIPE)
        self.view.assert_called_once_with(interactive=True)
        viewer = self.view.return_value
        self.assertIn(viewer.url, out)
        self.assertNotIn(viewer.url, str(writes(self.broker)))
        self.assertNotIn("local page", str(writes(self.broker)))
        self.assertEqual([call.args[0] for call in viewer.set_local.call_args_list],
                         [True, False, True, False, True])
        viewer.close.assert_called_once()

    def test_profile_save_restart_and_offline_forget(self):
        out = self.invoke(*PROFILE, events=[*SAVE, "inspect"], replies=[{"sealed": SEALED}])
        self.assertIn("/confirm save-exit", out)
        self.assertIn("Encrypted browser profile saved", out)
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN, "--profile"])
        self.assertEqual(self.launch.call_args_list[0].kwargs["stderr"], subprocess.DEVNULL)
        self.assertEqual(self.prompt.call_count, 2)
        self.assertEqual(json.loads(writes(self.broker)[0]), LOCAL)
        start, end = map(json.loads, writes(self.adapter))
        self.assertRegex(start["scope"], r"^[0-9a-f]{64}$")
        self.assertEqual(start, {"profile": "start", "sealed": "", "scope": start["scope"],
                                 "key": base64.b64encode(KEY).decode()})
        self.assertEqual(end, {"profile": "save-exit"})
        path, = self.vault.glob("*.vault")
        record = path.read_bytes()
        self.assertEqual(record, self.derive.call_args.kwargs["salt"] + base64.b64decode(SEALED))

        # A fresh pairing needs a new grant even when resuming an existing profile.
        self.invoke("browser", "--profile", "work", SITE + "/", events=[
            {"input": "inspect"}, "/resume", {"input": "inspect"}, "/save-exit", "/cancel", "/confirm save-exit",
        ], status="disconnected without saving")
        self.prompt.assert_called_once()
        self.assertEqual(self.derive.call_args.kwargs["salt"], record[:16])
        self.assertEqual([json.loads(r) for r in writes(self.adapter)], [{**start, "sealed": SEALED}])
        self.assertEqual([json.loads(r) for r in writes(self.broker)[1:]], [{"text": "@handoff"}] * 2)
        self.assertEqual(path.read_bytes(), record)

        self.invoke("browser", SITE)
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN])
        self.assertEqual(writes(self.adapter), [])
        self.prompt.assert_not_called()
        self.assertEqual(path.read_bytes(), record)
        for tenant, name, remains in (("other", "work", True), ("blue", "home", True),
                                       ("blue", "work", False), ("blue", "work", False)):
            present = path.exists()
            out = self.invoke("browser", SITE, "--forget-profile", name, tenant=tenant, tty=(False, False, False))
            self.assertIn("Profile deleted" if present and not remains else "No profile found", out)
            self.assert_no_contact()
            self.prompt.assert_not_called()
            self.derive.assert_not_called()
            self.assertEqual(path.exists(), remains)
        self.assertFalse(self.store.exists())

    def test_profile_watch_and_share_are_separate_grants(self):
        out = self.invoke(*PROFILE, "--watch", events=[
            {"input": "inspect"}, "/share", {"input": "/confirm share"}, "/confirm share",
            1201, {"input": "inspect", "id": "1201", "expires": 4201, "profile": "save-exit", "grant": GRANT},
            "/takeover", {"input": "inspect"}, "/save-exit",
        ], replies=[{"text": APPROVED, "sealed": SEALED}, {"text": LOCAL_PAGE}],
            status="disconnected without saving")
        self.assertEqual(self.check_pair("bridge"), [SITE, PIN, "--profile", "--watch"])
        self.assertEqual(self.launch.call_args_list[0].kwargs["stderr"], subprocess.PIPE)
        self.view.assert_called_once_with(interactive=True)
        viewer = self.view.return_value
        self.assertEqual([call.args[0] for call in viewer.set_local.call_args_list], [True, False, True])
        viewer.close.assert_called_once()
        for part in (viewer.url, "/confirm share", "local only", "work", "blue", SITE):
            self.assertIn(part, out)
        self.assertEqual([json.loads(r) for r in writes(self.broker)[1:]], [
            {"text": "@handoff"}, {"text": "@handoff"}, {"text": APPROVED}, {"text": "@handoff"},
        ])
        self.assertEqual(viewer.set_local.call_args_list[1].args, (False, 301000))
        self.assertEqual([json.loads(r) for r in writes(self.adapter)[1:]], [
            {"profile": "grant", "grant": GRANT, "started": 1000, "until": 301000},
            {"input": "inspect", "snapshot": "", "grant": GRANT, "expires": 4201},
            {"profile": "revoke", "grant": GRANT}, {"input": "inspect", "snapshot": ""},
        ])
        self.assertFalse(list(self.vault.glob("*.vault")))

    def test_idle_deadline_and_takeover_while_waiting_for_a_private_reply(self):
        ping = {"ping": True}
        step = {"input": "inspect", "id": "1201", "expires": 4201, "grant": GRANT}
        for action, count in (([step, ("/takeover", "adapter")], 4), ([step, ("/takeover", "broker")], 3),
                              ([step, ("/takeover", "before-send")], 3), ([61000, step], 3)):
            out = self.invoke(*PROFILE, events=["/share 1", "/confirm share", 1201, ping, *action, ping],
                              replies=[{"text": APPROVED}], status="disconnected without saving")
            self.assertEqual([json.loads(r) for r in writes(self.broker)],
                             [LOCAL, {"grant": GRANT, "until": 61000}, {"text": "@handoff"}, LOCAL])
            self.assertEqual(json.loads(writes(self.adapter)[-1]), {"profile": "revoke", "grant": GRANT})
            self.assertEqual(len(writes(self.adapter)), count)
            self.assertNotIn(APPROVED, out)

    def test_final_vault_check_cannot_release_an_expired_or_revoked_reply(self):
        ping = {"ping": True}
        step = {"input": "inspect", "id": "1201", "expires": 4201, "grant": GRANT}
        start = ["/share 1", "/confirm share", 1201]
        for event, after in ((4201, {"grant": GRANT, "until": 61000}), (61000, LOCAL), ("/takeover", LOCAL)):
            self.invoke(*PROFILE, events=[*start, step, (event, "adapter-vault"), ping, KeyboardInterrupt()],
                        replies=[{"text": APPROVED}])
            self.assertEqual(list(map(json.loads, writes(self.broker))), [LOCAL, {"text": "@handoff"}, after])
        self.invoke(*PROFILE, events=[*start, ping, ("/takeover", "broker-vault"), KeyboardInterrupt()])
        self.assertEqual(list(map(json.loads, writes(self.broker))), [LOCAL, LOCAL])

    def test_profile_rejects_bad_options_and_redirected_streams_before_contact(self):
        for args in (("--profile", "work"), (SITE, "--profile"), (SITE, "--forget-profile"),
                     (SITE, "--profile", "--watch"), (SITE, "--profile", "work", "--profile", "work"),
                     (SITE, "--profile", "work", "--forget-profile", "work"),
                     (SITE, "--forget-profile", "work", "--watch"),
                     (SITE, "--profile", "work", "--checkpoint"),
                     (SITE, "--profile", "work", "--forget-checkpoint"),
                     (SITE, "--forget-profile", "work", "--checkpoint")):
            with self.subTest(args=args):
                self.invoke("browser", *args, status="Usage")
                self.assert_no_contact()
                self.prompt.assert_not_called()
        for name in ("../path", "Work", "x" * 33, "work\n", "_unlabeled"):
            for flag in ("--profile", "--forget-profile"):
                with self.subTest(name=name, flag=flag):
                    self.invoke("browser", SITE, flag, name, status="Usage")
                    self.assert_no_contact()
                    self.prompt.assert_not_called()
        for tty in ((False, True, True), (True, False, True), (True, True, False)):
            with self.subTest(tty=tty):
                self.invoke(*PROFILE, tty=tty, status="terminal")
                self.assert_no_contact()
                self.prompt.assert_not_called()
        self.invoke("browser", "https://1.1.1.1", "--profile", "work", status="named HTTPS")
        self.assert_no_contact()
        self.invoke(*PROFILE, dns=("198.18.0.1",), status="public IPv4")
        self.install.assert_not_called()
        self.launch.assert_not_called()

    def test_profile_requires_local_docker_before_unlock_and_pins_the_endpoint(self):
        for endpoint in ("", "ssh://example.invalid", "tcp://127.0.0.1:2376", "unix://relative",
                         "unix:///example\nsecond", "unix:///socket?bad"):
            self.invoke(*PROFILE, endpoint=endpoint, status="local Docker")
            self.lookup.assert_not_called()
            self.prompt.assert_not_called()
            self.launch.assert_not_called()
        self.invoke(*PROFILE, docker_env={"DOCKER_HOST": "ssh://example.invalid"}, status="local Docker")
        self.prompt.assert_not_called()
        self.invoke(*PROFILE, docker_env={"DOCKER_CONTEXT": "desktop-linux"}, events=SAVE,
                    replies=[{"sealed": SEALED}])
        self.context.assert_called_once()
        for call in self.launch.call_args_list:
            self.assertEqual(call.args[0][:2], ["docker", "--host=unix:///run/docker.sock"])
            self.assertNotIn("DOCKER_CONTEXT", call.kwargs["env"])
        self.assertEqual(self.install.call_args_list[-1].args[0][:2], ["docker", "--host=unix:///run/docker.sock"])

    def test_profile_lock_change_during_inspection_withholds_response(self):
        def changed():
            lock, = self.vault.glob("*.lock")
            lock.unlink()
            yield {"text": APPROVED}
        self.invoke(*PROFILE, events=[
            "/share", "/confirm share", 1201, {"input": "inspect", "id": "1201", "expires": 4201, "grant": GRANT},
        ], replies=changed(), status="No save confirmed")
        self.assertEqual(len(writes(self.adapter)), 4)
        self.assertEqual(json.loads(writes(self.adapter)[-1]), {"profile": "revoke", "grant": GRANT})
        self.assertEqual(json.loads(writes(self.broker)[0]), LOCAL)

    def test_busy_profile_cannot_be_started_or_deleted(self):
        self.invoke(*PROFILE, events=SAVE, replies=[{"sealed": SEALED}])
        path, = self.vault.glob("*.vault")
        lock, = self.vault.glob("*.lock")
        record = path.read_bytes()
        with lock.open("rb") as active:
            fcntl.flock(active, fcntl.LOCK_EX | fcntl.LOCK_NB)
            for flag in ("--profile", "--forget-profile"):
                self.invoke("browser", SITE, flag, "work", status="in use")
                self.assert_no_contact()
                self.prompt.assert_not_called()
                self.assertEqual(path.read_bytes(), record)

    def test_failed_profile_unlock_never_pairs_or_overwrites(self):
        self.invoke(*PROFILE, passwords=(PASSPHRASE, "different local phrase"), status="did not match")
        self.launch.assert_not_called()
        self.derive.assert_not_called()
        self.invoke(*PROFILE, events=SAVE, replies=[{"sealed": SEALED}])
        path, = self.vault.glob("*.vault")
        record = path.read_bytes()
        self.invoke(*PROFILE, greeting=SEALED, status="Profile could not start")
        self.launch.assert_called_once()
        self.assertEqual(writes(self.broker), [])
        self.assertEqual(path.read_bytes(), record)

    def test_interrupted_or_failed_profile_save_preserves_previous_record(self):
        self.invoke(*PROFILE, events=SAVE, replies=[{"sealed": SEALED}])
        path, = self.vault.glob("*.vault")
        record = path.read_bytes()
        out = self.invoke(*PROFILE, events=["/save-exit", KeyboardInterrupt()])
        self.assertIn("No save confirmed", out)
        self.assertEqual(len(writes(self.adapter)), 1)
        self.assertEqual(path.read_bytes(), record)
        replacement = base64.b64encode(b"interrupted replacement" * 3).decode()
        for reply, code in (({"sealed": "invalid"}, 0), ({"sealed": replacement}, 1)):
            with self.subTest(code=code):
                self.invoke(*PROFILE, events=SAVE, replies=[reply], exit_code=code, status="No save confirmed")
                self.assertEqual(json.loads(writes(self.broker)[0]), LOCAL)
                self.assertEqual(path.read_bytes(), record)

    def test_bad_arguments_and_redirected_review_fail_before_contact(self):
        for args in (("--checkpoint",), ("--forget-checkpoint",), (SITE, SITE), (SITE, "--unknown"),
                     (SITE, "--checkpoint", "--checkpoint"), (SITE, "--checkpoint", "--forget-checkpoint"),
                     (SITE, "--watch", "--forget-checkpoint")):
            with self.subTest(args=args):
                self.invoke("browser", *args, status="Usage")
                self.assert_no_contact()
        for tty in ((False, True, True), (True, False, True)):
            with self.subTest(tty=tty):
                self.invoke("browser", SITE, "--checkpoint", tty=tty, status="interactive terminal")
                self.assert_no_contact()
        self.invoke("browser", SITE + "/private", "--checkpoint", status="HTTPS origin")
        self.assert_no_contact()
        long_origin = "https://" + ("a" * 60 + ".") * 4 + "test"
        self.invoke("browser", long_origin, "--checkpoint", status="too long")
        self.assert_no_contact()
        self.invoke("browser", SITE, "--checkpoint", tenant="../other", status="Invalid tenant")
        self.assert_no_contact()
        self.assertFalse(self.store.exists())
        self.assertFalse((self.root / ".toolchain").exists())

    def test_wrapper_help_does_not_initialize_an_installation(self):
        wrapper = self.root / "ratchet"
        shutil.copyfile(ROOT / "ratchet", wrapper)
        # Only the tools needed to dispatch --help are available to the shell.
        tools = self.root / "bin"
        tools.mkdir()
        for name in ("dirname", "id"):
            (tools / name).symlink_to(shutil.which(name))
        (tools / "python3").symlink_to(sys.executable)
        result = subprocess.run(["/bin/sh", str(wrapper), "computer", "browser", "--help"],
                                cwd=self.root, env={"PATH": str(tools), "HOME": str(self.home)},
                                capture_output=True, text=True, timeout=5, check=True)
        self.assertIn("--forget-checkpoint", result.stdout)
        self.assertIn("--profile", result.stdout)
        self.assertIn("--forget-profile", result.stdout)
        self.assertIn("one OS user", result.stdout)
        self.assertIn("All tenant administrators", result.stdout)
        self.assertIn("/share N USER", result.stdout)
        self.assertIn("/confirm share CODE", result.stdout)
        self.assertIn("chat history", result.stdout)
        for name in (".env", ".tenants", "workspace", ".toolchain"):
            self.assertFalse((self.root / name).exists())


if __name__ == "__main__":
    unittest.main()

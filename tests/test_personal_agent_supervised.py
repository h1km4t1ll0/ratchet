"""Restart a real private login registration without a supervisor or network."""

from contextlib import ExitStack, nullcontext, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from runtime.personal import sync_agent_identity as identity, sync_agent_job as job
from runtime.personal import sync_background as background, sync_poll as poll
from runtime.personal.client import Problem, Revoked
from runtime.personal.sync_agent_files import AgentFile
from runtime.personal.sync_store import Store


NOW = 1800000000
INSTANCE, OTHER = "ab" * 16, "cd" * 16
SUBJECT = "synthetic-owner"
CFG = poll.config(dict(port=17341, tenant="fixture", username="tester", service="drive",
                       identifier="synthetic-folder", interval=300))


class ProcessExit(Exception):
    """Simulate process loss after a completed attempt and before the next one."""


class SupervisedWorker(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        for name in ("subprocess.run", "socket.socket", "builtins.input", "getpass.getpass",
                     "runtime.personal.connect_keychain.read"):
            denied = stack.enter_context(patch(name, side_effect=AssertionError("Unexpected external access")))
            self.addCleanup(denied.assert_not_called)
        self.domain = stack.enter_context(patch.object(background.supervisor, "domain", return_value="gui/501"))
        self.logs = StringIO()
        stack.enter_context(redirect_stdout(self.logs))
        stack.enter_context(redirect_stderr(self.logs))

        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        self.workspace = self.home / "Synthetic checkout"
        self.workspace.mkdir(mode=0o700)
        self.python = self.home / "fake-python"
        self.python.write_bytes(b"fixture")
        self.python.chmod(0o700)
        stack.enter_context(patch.object(identity, "_workspace", return_value=self.workspace))
        stack.enter_context(patch.object(identity, "sys", executable=str(self.python)))

        self.directory = self.home / ".ratchet-sync-work"
        self.directory.mkdir(mode=0o700)
        self.store = stack.enter_context(Store(self.directory))
        self.grant = dict(config=CFG, account=poll.digest("drive", SUBJECT), running=True,
                          source=poll.digest("drive", SUBJECT, CFG["identifier"]), consent=str(uuid4()))
        self.saved = dict(result="ok", consent=self.grant["consent"], next=NOW, failures=0)
        self.store.write("config.json", CFG)
        self.store.write("grant.json", self.grant)
        self.store.write("state.json", self.saved)
        self.store.write("provider.json", dict(synthetic="private-fixture"))
        self.registration = identity.identity(self.store, self.grant, INSTANCE)
        self.store.write("agent.json", self.registration)
        with AgentFile(self.registration["label"], create=True) as file:
            file.create(job.encoded(self.registration))
            self.plist = file.path

        self.startup = stack.enter_context(patch.object(background, "time"))
        self.startup.sleep.side_effect = AssertionError("Unexpected activation delay")
        self.clock = stack.enter_context(patch.object(poll, "time"))
        self.clock.time.return_value = NOW
        self.clock.monotonic.return_value = 10
        self.clock.sleep.side_effect = ProcessExit
        stack.enter_context(patch.object(poll.random, "randint", return_value=0))
        self.receipt = dict(enabled=True, consent=self.grant["consent"], version=str(uuid4()),
                            healthRevision=str(uuid4()), health=None)
        self.local = Mock()
        self.local.sync.side_effect = self.answer
        self.session = stack.enter_context(patch.object(poll, "session", return_value=nullcontext(self.local)))
        self.auth = stack.enter_context(patch.object(poll, "authorize", return_value=(Mock(), SUBJECT)))
        self.scan = stack.enter_context(patch.object(poll, "snapshot", return_value=[]))

    def tearDown(self):
        self.domain.assert_called()
        for value in (self.grant["consent"], self.receipt["version"], "private-fixture", SUBJECT,
                      CFG["identifier"], str(self.home), "synthetic-outage"):
            self.assertNotIn(value, self.logs.getvalue())

    def answer(self, action, source, service, **fields):
        self.assertEqual((source, service), (self.grant["source"], CFG["service"]))
        if action == "status":
            return dict(self.receipt)
        self.assertIn(action, ("apply", "health"))
        self.assertEqual(fields["consent"], self.grant["consent"])
        self.assertEqual(fields["version"], self.receipt["version"])
        if action == "health" and fields["status"] == "blocked":
            self.assertEqual(poll.grant(self.store), dict(self.grant, running=False))
            self.assertEqual(poll.state(self.store, self.grant)["result"], "suspended")
        return {"count": 0}

    def writes(self):
        return [c.args[0] for c in self.local.sync.call_args_list if c.args[0] != "status"]

    def restart(self, instance=INSTANCE, result=0):
        with Store(self.directory) as reopened:
            self.assertEqual(background.supervised(reopened, instance), result)

    def test_removed_registration_stale_instance_and_new_grant_do_nothing(self):
        self.restart(OTHER)
        self.store.delete("agent.json")
        self.restart()
        self.store.write("agent.json", self.registration)
        for change in (dict(running=False), dict(consent=str(uuid4())), dict(account="f" * 64)):
            self.store.write("grant.json", dict(self.grant, **change))
            self.restart()
        self.store.delete("grant.json")
        self.restart()
        self.session.assert_not_called()
        self.assertEqual(self.store.read("state.json"), self.saved)

    def test_copy_under_original_path_has_no_authority(self):
        self.directory.rename(self.home / "old")
        self.directory.mkdir(mode=0o700)
        with Store(self.directory) as copy:
            for name in ("config.json", "grant.json", "provider.json", "agent.json", "state.json"):
                copy.write(name, self.store.read(name))
            self.assertNotEqual(copy.identity().st_ino, self.registration["storeInode"])
        self.restart()
        self.session.assert_not_called()

    def test_missing_modified_or_public_plist_refuses_startup(self):
        self.plist.chmod(0o644)
        self.restart()
        self.plist.chmod(0o600)
        self.plist.write_bytes(job.encoded(identity.identity(self.store, self.grant, OTHER)))
        self.restart()
        self.plist.unlink()
        self.restart()
        self.session.assert_not_called()
        self.assertEqual(poll.grant(self.store), self.grant)

    def test_safe_metadata_change_survives_restart_but_unsafe_permissions_stop_it(self):
        # A chmod can change ctime without replacing the approved interpreter.
        self.python.chmod(0o500)
        with self.assertRaises(ProcessExit):
            self.restart()
        self.assertEqual(self.writes(), ["apply"])
        self.clock.time.return_value += CFG["interval"]
        self.python.chmod(0o702)
        self.restart()
        self.session.assert_called_once()
        self.assertEqual(self.writes(), ["apply"])

    def test_interrupted_activation_waits_only_for_a_bounded_time(self):
        self.store.write("agent-pending.json", self.registration)
        self.store.delete("agent.json")
        self.startup.sleep.side_effect = [None] * 100
        self.restart()
        waits = [c.args[0] for c in self.startup.sleep.call_args_list]
        self.assertGreater(sum(waits), 0)
        self.assertLessEqual(sum(waits), 15)
        self.session.assert_not_called()
        self.assertIsNone(self.store.read("agent.json", optional=True))
        self.assertEqual(self.store.read("agent-pending.json"), self.registration)

    def test_bootstrap_waits_until_pending_is_cleared_even_after_active_is_written(self):
        self.store.write("agent-pending.json", self.registration)
        self.store.delete("agent.json")

        def progress(seconds):
            self.session.assert_not_called()
            self.assertGreater(seconds, 0)
            if self.startup.sleep.call_count == 1:
                self.store.write("agent.json", self.registration)
            else:
                self.store.delete("agent-pending.json")

        self.startup.sleep.side_effect = progress
        with self.assertRaises(ProcessExit):
            self.restart()
        self.assertEqual(self.startup.sleep.call_count, 2)
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual(self.writes(), ["apply"])
        self.assertEqual(self.store.read("state.json"), dict(self.saved, next=NOW + 300))

    def test_pending_install_replaced_while_waiting_does_not_inherit_the_replacement(self):
        self.store.write("agent-pending.json", self.registration)
        self.store.delete("agent.json")
        replacement = identity.identity(self.store, self.grant, OTHER)

        def activate(seconds):
            self.store.write("agent.json", replacement)
            self.plist.write_bytes(job.encoded(replacement))
            self.store.delete("agent-pending.json")

        self.startup.sleep.side_effect = activate
        self.restart()
        self.startup.sleep.assert_called_once()
        self.session.assert_not_called()
        self.assertEqual(self.store.read("agent.json"), replacement)
        self.assertEqual(self.store.read("state.json"), self.saved)

    def test_worker_conflict_is_retryable_then_only_one_scan_runs(self):
        with self.store.lock("worker.lock"):
            self.restart(result=1)
            self.session.assert_not_called()
            self.assertEqual(self.store.read("state.json"), self.saved)
        with self.assertRaises(ProcessExit):
            self.restart()
        self.assertEqual(self.writes(), ["apply"])
        with self.assertRaises(ProcessExit):
            self.restart()
        self.session.assert_called_once()
        self.assertEqual(self.writes(), ["apply"])

    def test_server_outage_backoff_survives_reentry_until_due(self):
        self.session.side_effect = Problem("synthetic-outage")
        for now, attempts, due in ((NOW, 1, NOW + 300), (NOW + 300, 2, NOW + 900)):
            self.clock.time.return_value = now
            with self.assertRaises(ProcessExit):
                self.restart()
            self.assertEqual(self.store.read("state.json"),
                             dict(self.saved, result="retry", failures=attempts, next=due))
            self.clock.time.return_value = due - 1
            with self.assertRaises(ProcessExit):
                self.restart()
            self.assertEqual(self.session.call_count, attempts)
            self.clock.sleep.assert_called_with(1)
            self.auth.assert_not_called()
        self.session.side_effect = None
        self.clock.time.return_value = NOW + 900
        with self.assertRaises(ProcessExit):
            self.restart()
        self.assertEqual(self.writes(), ["apply"])
        self.assertEqual(self.store.read("state.json"), dict(self.saved, next=NOW + 1200))

    def test_stop_during_backoff_leaves_grant_and_schedule_unchanged(self):
        retry = dict(self.saved, result="retry", failures=1, next=NOW + 1)
        self.store.write("state.json", retry)

        def stopping(seconds):
            self.store.write("agent-pending.json", self.registration)
            self.clock.time.return_value += seconds

        self.clock.sleep.side_effect = stopping
        self.restart()
        self.clock.sleep.assert_called_once_with(1)
        self.session.assert_not_called()
        self.assertEqual(self.store.read("grant.json"), self.grant)
        self.assertEqual(self.store.read("state.json"), retry)

    def test_revoked_server_grant_exits_before_read_and_stays_off(self):
        self.receipt.update(enabled=False)
        self.restart()
        self.restart()
        self.session.assert_called_once()
        self.auth.assert_not_called()
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.store.read("grant.json"), dict(self.grant, running=False))
        self.assertEqual(self.store.read("state.json"), dict(self.saved, result="suspended", next=0))

    def test_provider_revocation_reports_blocked_once_after_suspension(self):
        self.auth.side_effect = Revoked("private-fixture")
        self.restart()
        self.restart()
        self.session.assert_called_once()
        self.scan.assert_not_called()
        self.assertEqual(self.writes(), ["health"])
        self.local.sync.assert_called_with("health", self.grant["source"], "drive", version=self.receipt["version"],
                                           consent=self.grant["consent"], healthRevision=self.receipt["healthRevision"],
                                           status="blocked", delay=0)

    def test_registration_replaced_during_scan_prevents_further_reads_or_writes(self):
        replacement = identity.identity(self.store, self.grant, OTHER)

        def replace(*args):
            self.store.write("agent.json", replacement)
            self.plist.write_bytes(job.encoded(replacement))
            return []

        self.scan.side_effect = replace
        self.restart()
        self.restart()
        self.scan.assert_called_once()
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.store.read("state.json"), self.saved)
        self.assertEqual(self.store.read("grant.json"), self.grant)

    def test_replacement_during_suspension_prevents_even_the_final_report(self):
        replacement = identity.identity(self.store, self.grant, OTHER)
        self.auth.side_effect = Revoked("private-fixture")
        write = self.store.write

        def replace(name, value):
            write(name, value)
            if name == "state.json":
                write("agent.json", replacement)

        with patch.object(self.store, "write", side_effect=replace):
            self.assertEqual(background.supervised(self.store, INSTANCE), 0)
        self.assertEqual(self.store.read("agent.json"), replacement)
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.store.read("grant.json"), dict(self.grant, running=False))

    def test_changed_checkout_during_suspension_prevents_final_report(self):
        self.auth.side_effect = Revoked("private-fixture")
        write = self.store.write

        def replace(name, value):
            write(name, value)
            if name == "state.json":
                self.workspace.rename(self.home / "previous")
                self.workspace.mkdir(mode=0o700)

        with patch.object(self.store, "write", side_effect=replace):
            self.assertEqual(background.supervised(self.store, INSTANCE), 0)
        self.assertEqual(self.store.read("grant.json"), dict(self.grant, running=False))
        self.assertEqual(self.writes(), [])

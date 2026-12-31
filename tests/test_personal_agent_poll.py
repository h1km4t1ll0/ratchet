"""A stopped or replaced login job cannot keep using an otherwise valid grant."""

from contextlib import ExitStack, nullcontext, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.personal import sync_poll as sync
from runtime.personal.client import Problem, Revoked
from runtime.personal.sync_store import Store


CFG = sync.config(dict(port=3000, tenant="test", username="fake", service="drive", identifier="test-folder"))
ACCOUNT = "fixture-account"
SOURCE = sync.digest("drive", ACCOUNT, CFG["identifier"])
CONSENT = "10000000-0000-4000-8000-000000000001"
GRANT = dict(config=CFG, source=SOURCE, account=sync.digest("drive", ACCOUNT), consent=CONSENT, running=True)
STATUS = dict(consent=CONSENT, enabled=True, version="20000000-0000-4000-8000-000000000002",
              healthRevision="30000000-0000-4000-8000-000000000003", health=None)
START = 1800000000
SAVED = dict(consent=CONSENT, result="ok", failures=0, next=START)


class Stopped(Exception):
    pass


class AgentPoll(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        directory = stack.enter_context(TemporaryDirectory(dir=build))
        self.store = stack.enter_context(Store(directory))
        self.store.write("config.json", CFG)
        self.store.write("grant.json", GRANT)
        self.store.write("provider.json", {"synthetic": "test-provider"})
        self.store.write("state.json", SAVED)
        self.store.write("agent.json", {"instance": "original"})
        self.stopped = Stopped()
        self.logs = StringIO()
        stack.enter_context(redirect_stdout(self.logs))
        stack.enter_context(redirect_stderr(self.logs))
        stack.enter_context(patch("socket.socket", side_effect=AssertionError("Unexpected network access")))
        self.clock = stack.enter_context(patch.object(sync, "time"))
        self.clock.time.return_value = START
        self.clock.monotonic.return_value = 10
        self.clock.sleep.side_effect = AssertionError("Unexpected delay")
        self.local = Mock()
        self.local.sync.side_effect = self.answer
        self.session = stack.enter_context(patch.object(sync, "session", return_value=nullcontext(self.local)))
        self.api = Mock()
        self.auth = stack.enter_context(patch.object(sync, "authorize", return_value=(self.api, ACCOUNT)))
        self.scan = stack.enter_context(patch.object(sync, "snapshot", return_value=[]))

    def check(self):
        if self.store.read("agent.json", optional=True) != {"instance": "original"}:
            raise self.stopped

    def stop(self):
        self.store.delete("agent.json")

    def replace(self):
        self.store.write("agent.json", {"instance": "new"})

    def answer(self, action, *args, **kwargs):
        return STATUS if action == "status" else {"count": 0}

    def assert_stopped(self, *, written=None, saved=SAVED):
        with self.assertRaises(Stopped) as stopped:
            sync.worker(self.store, once=False, check=self.check)
        self.assertIs(stopped.exception, self.stopped)
        self.assertEqual(self.logs.getvalue(), "")
        self.assertEqual(sync.grant(self.store), GRANT)
        if saved is not None:
            self.assertEqual(self.store.read("state.json"), saved)
        writes = [c.args[0] for c in self.local.sync.call_args_list if c.args[0] != "status"]
        self.assertEqual(writes, written or [])
        with self.store.lock("worker.lock"):
            pass  # The next worker can acquire its lease.

    def test_removed_registration_stops_before_reading_grant_or_directory_credentials(self):
        self.stop()
        with patch.object(sync, "grant", side_effect=AssertionError("Unexpected grant read")):
            with self.assertRaises(Stopped) as stopped:
                sync.worker(self.store, once=False, check=self.check)
            self.assertIs(stopped.exception, self.stopped)
            with self.assertRaises(Stopped):
                sync.poll(self.store, GRANT, check=self.check)
        self.session.assert_not_called()

    def test_replacement_during_wait_prevents_next_poll(self):
        pending = dict(SAVED, next=START + 1)
        self.store.write("state.json", pending)

        def wake(seconds):
            self.clock.time.return_value += seconds
            self.replace()

        self.clock.sleep.side_effect = wake
        self.assert_stopped(saved=pending)
        self.clock.sleep.assert_called_once_with(1)
        self.session.assert_not_called()

    def test_removal_during_password_prompt_prevents_login(self):
        context = Mock()
        context.__enter__ = Mock(side_effect=AssertionError("Unexpected login"))
        context.__exit__ = Mock()

        def prompt(*args):
            self.stop()
            return context

        self.session.side_effect = prompt
        self.assert_stopped()
        context.__enter__.assert_not_called()

    def test_replacement_during_provider_prompt_prevents_authorization(self):
        def prompt(*args):
            self.replace()
            return {"synthetic": "test-provider"}

        with patch.object(sync, "credential", side_effect=prompt) as lookup:
            self.assert_stopped()
            lookup.assert_called_once()
        self.auth.assert_not_called()

    def test_stop_between_token_and_account_requests_prevents_second_request(self):
        def authorize(service, credentials, before_read):
            before_read()
            self.stop()
            before_read()
            self.fail("Provider account requested after removal.")

        self.auth.side_effect = authorize
        self.assert_stopped()
        self.auth.assert_called_once()
        self.scan.assert_not_called()

    def test_stop_during_server_check_prevents_pending_page_request(self):
        def status(*args, **kwargs):
            self.stop()
            return STATUS

        def page(api, *args):
            api.before_read()
            self.local.sync.side_effect = status
            api.before_read()
            self.fail("Provider contacted after removal.")

        self.scan.side_effect = page
        self.assert_stopped()
        self.scan.assert_called_once()

    def test_replacement_during_last_credential_check_prevents_upload(self):
        def prompt(*args):
            if self.scan.call_count == 2:
                self.replace()
            return {"synthetic": "test-provider"}

        with patch.object(sync, "credential", side_effect=prompt):
            self.assert_stopped()
        self.assertEqual(self.scan.call_count, 2)

    def test_stop_during_apply_cannot_write_a_schedule_on_return(self):
        def upload(action, *args, **kwargs):
            if action == "apply":
                self.stop()
            return self.answer(action, *args, **kwargs)

        self.local.sync.side_effect = upload
        self.assert_stopped(written=["apply"])

    def test_provider_failure_after_stop_cannot_suspend_retry_or_report(self):
        for error in (Revoked(), Problem()):
            def fail(*args):
                self.stop()
                raise error

            with self.subTest(error=type(error)):
                self.store.write("agent.json", {"instance": "original"})
                self.scan.side_effect = fail
                self.assert_stopped()

    def test_replacement_after_local_retry_prevents_server_report(self):
        self.scan.side_effect = Problem()
        write = self.store.write

        def replace(name, value):
            write(name, value)
            if name == "state.json":
                write("agent.json", {"instance": "new"})

        with patch.object(self.store, "write", side_effect=replace):
            self.assert_stopped(saved=None)
        self.assertEqual(self.store.read("state.json")["result"], "retry")

    def test_expired_provider_consent_suspends_then_reports_blocked(self):
        self.auth.side_effect = Revoked()
        self.assertEqual(sync.worker(self.store, once=False, check=self.check), 0)
        self.scan.assert_not_called()
        self.assertFalse(sync.grant(self.store)["running"])
        self.assertEqual(sync.state(self.store, GRANT)["result"], "suspended")
        self.local.sync.assert_called_with("health", SOURCE, "drive", version=STATUS["version"],
                                           consent=CONSENT, healthRevision=STATUS["healthRevision"],
                                           status="blocked", delay=0)
        self.check()

    def test_genuine_revocation_still_suspends_without_touching_registration(self):
        self.local.sync.side_effect = None
        self.local.sync.return_value = dict(STATUS, enabled=False)
        self.assertEqual(sync.worker(self.store, once=False, check=self.check), 0)
        self.auth.assert_not_called()
        self.assertFalse(sync.grant(self.store)["running"])
        self.assertEqual(sync.state(self.store, GRANT)["result"], "suspended")
        self.check()

"""Offline poll cycles with a real private store and deterministic scheduling."""

from contextlib import ExitStack, nullcontext, redirect_stderr, redirect_stdout
from datetime import datetime, timezone
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, call, patch

from runtime.personal import sync_poll as sync
from runtime.personal.client import Problem, Revoked
from runtime.personal.sources import Row
from runtime.personal.sync_store import Store


CONSENT = "10000000-0000-4000-8000-000000000001"
NEW = "10000000-0000-4000-8000-000000000002"
VERSION = "20000000-0000-4000-8000-000000000001"
NOW = datetime(2026, 2, 1, tzinfo=timezone.utc)
START = int(NOW.timestamp())
ROW = Row("remote-key", "Private appointment", START * 1000, (START + 600) * 1000)
OTHER = Row("other-key", "Second appointment", ROW.start, ROW.end)
ACCOUNT = "synthetic-subject"
CONFIG = sync.config(dict(port=3000, tenant="test", username="fake", service="calendar",
                          identifier="private@example.invalid", interval=300))
SOURCE = sync.digest("calendar", ACCOUNT, CONFIG["identifier"])
GRANT = dict(config=CONFIG, source=SOURCE, account=sync.digest("calendar", ACCOUNT), consent=CONSENT, running=True)
SCOPE = SOURCE, "calendar"


class SyncPoll(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.directory = stack.enter_context(TemporaryDirectory(dir=build))
        self.store = stack.enter_context(Store(self.directory))
        self.store.write("config.json", CONFIG)
        self.store.write("grant.json", GRANT)
        self.store.write("provider.json", {"synthetic": "credential-marker"})

        self.logs = StringIO()
        stack.enter_context(redirect_stdout(self.logs))
        stack.enter_context(redirect_stderr(self.logs))
        self.clock = stack.enter_context(patch.object(sync, "time"))
        self.clock.time.return_value = START
        self.clock.monotonic.return_value = 10
        self.clock.sleep.side_effect = AssertionError("Unexpected wait")
        stack.enter_context(patch.object(sync, "datetime")).now.return_value = NOW
        self.jitter = stack.enter_context(patch.object(sync, "random")).randint
        self.jitter.side_effect = lambda low, high: high
        self.local = Mock()
        self.local.sync.side_effect = self.reply
        self.session = stack.enter_context(patch.object(sync, "session", return_value=nullcontext(self.local)))
        self.api = Mock()
        self.auth = stack.enter_context(patch.object(sync, "authorize", return_value=(self.api, ACCOUNT)))
        self.read = stack.enter_context(patch.object(sync.sync_calendar, "collect", return_value=(ROW,)))

    def tearDown(self):
        for private in (ACCOUNT, CONFIG["identifier"], SOURCE, CONSENT, ROW.title, "credential-marker"):
            self.assertNotIn(private, self.logs.getvalue())

    def reply(self, action, source, service, **fields):
        self.assertEqual((source, service), SCOPE)
        if action == "status":
            return dict(enabled=True, consent=CONSENT, version=VERSION)
        if action == "stop":
            self.assertEqual(fields, {"consent": CONSENT})
            return dict(enabled=False, consent=CONSENT)
        self.assertEqual(action, "apply")
        self.assertEqual(fields["version"], VERSION)
        self.assertEqual(fields["consent"], CONSENT)
        return {"count": len(fields["events"])}

    def restart(self, once=True):
        with Store(self.directory) as reopened:
            return sync.worker(reopened, once=once)

    def test_two_reads_share_window_and_apply_only_scoped_changes(self):
        updated = Row(ROW.identifier, "Revised", ROW.start, ROW.end)
        self.read.side_effect = [(ROW, OTHER), (OTHER, ROW), (updated,), (updated,), (), ()]
        for count in (2, 1, 0):
            self.assertEqual(sync.poll(self.store, GRANT), {"count": count})
        self.assertEqual(self.read.call_args_list, [call(self.api, CONFIG["identifier"], NOW, 14)] * 6)
        payloads = [c.kwargs["events"] for c in self.local.sync.call_args_list if c.args[0] == "apply"]
        initial, changed, emptied = payloads
        first = next(event for event in initial if event["title"] == ROW.title)
        self.assertEqual(first["id"], sync.digest(SOURCE, ROW.identifier)[:32])
        self.assertEqual(changed, [dict(first, title="Revised")])
        self.assertEqual(emptied, [])

    def test_incomplete_or_unstable_reads_never_apply_even_an_empty_list(self):
        for previous, latest in (((ROW,), ()), ((), (ROW,)), ((), Problem()), ((ROW,), (ROW, ROW))):
            with self.subTest(previous=previous, latest=latest):
                self.read.side_effect = [previous, latest]
                self.local.sync.reset_mock()
                with self.assertRaises(Problem):
                    sync.poll(self.store, GRANT)
                self.local.sync.assert_called_once_with("status", *SCOPE)

    def test_old_matching_responses_are_discarded(self):
        self.clock.monotonic.side_effect = [10, 311]
        self.read.return_value = ()
        with self.assertRaises(Problem):
            sync.poll(self.store, GRANT)
        self.local.sync.assert_called_once_with("status", *SCOPE)

    def test_persistent_deferred_retries_with_jitter_and_success_reset(self):
        self.read.side_effect = [Problem("credential-marker"), Problem(), (ROW,), (ROW,)]
        for failures, delay in ((1, 360), (2, 720)):
            now = self.clock.time.return_value
            self.assertEqual(self.restart(), 1)
            self.assertEqual(self.store.read("state.json"),
                             dict(consent=CONSENT, result="retry", failures=failures, next=now + delay))
            self.clock.time.return_value += delay - 1
            self.assertEqual(self.restart(), 1)
            self.assertIn("deferred", self.logs.getvalue())
            self.assertEqual(self.session.call_count, failures)
            self.clock.time.return_value += 1
        self.assertEqual(self.jitter.call_args_list, [call(0, 60), call(0, 120)])
        self.assertEqual(self.restart(), 0)
        self.assertEqual(sync.state(self.store, GRANT),
                         dict(result="ok", failures=0, next=self.clock.time.return_value + 300))

    def test_bounded_delay_and_counter_for_repeated_failure(self):
        self.store.write("state.json", dict(consent=CONSENT, result="retry", failures=16, next=START))
        self.read.side_effect = Problem()
        self.assertEqual(self.restart(), 1)
        self.jitter.assert_called_once_with(0, 300)
        self.assertEqual(sync.state(self.store, GRANT),
                         dict(result="retry", failures=16, next=START + 21600 + 300))

    def test_old_retry_does_not_block_a_new_grant(self):
        self.store.write("state.json", dict(consent=NEW, result="retry", failures=2, next=START + 600))
        self.assertEqual(self.restart(), 0)
        self.assertEqual(self.store.read("state.json"),
                         dict(consent=CONSENT, result="ok", failures=0, next=START + 300))

    def test_invalid_schedule_or_grant_fails_before_network(self):
        saved = dict(consent=CONSENT, result="retry", failures=1, next=START)
        for change in (dict(failures=True), dict(failures=17), dict(next=-1), dict(result="unknown")):
            with self.subTest(change=change):
                self.store.write("state.json", dict(saved, **change))
                with self.assertRaises(Problem):
                    self.restart()
        self.store.delete("state.json")
        for change in (dict(running=1), dict(source="unknown"), dict(consent=None)):
            with self.subTest(change=change):
                self.store.write("grant.json", dict(GRANT, **change))
                with self.assertRaises(Problem):
                    self.restart()
        self.session.assert_not_called()

    def test_run_waits_after_restart_and_exits_promptly_on_stop(self):
        self.store.write("state.json", dict(consent=CONSENT, result="retry", failures=1, next=START + 1))

        def sleep(seconds):
            self.assertLessEqual(self.clock.sleep.call_count, 2)
            self.clock.time.return_value += seconds
            if self.clock.sleep.call_count == 2:
                self.store.write("grant.json", dict(GRANT, running=False))

        self.clock.sleep.side_effect = sleep
        self.assertEqual(self.restart(once=False), 0)
        self.assertEqual(self.clock.sleep.call_args_list, [call(1), call(2)])
        self.assertEqual(self.read.call_count, 2)
        self.assertEqual(self.restart(once=False), 0)
        self.assertEqual(self.restart(), 1)
        self.assertEqual(self.session.call_count, 1)

    def test_swapped_account_never_reads_or_applies(self):
        self.auth.return_value = self.api, "replacement-subject"
        self.assertEqual(self.restart(), 1)
        self.read.assert_not_called()
        self.local.sync.assert_called_with("stop", *SCOPE, consent=CONSENT)
        self.assertFalse(sync.grant(self.store)["running"])

    def test_reused_repository_name_does_not_transfer_consent(self):
        cfg = dict(CONFIG, service="github", identifier="example/project")
        del cfg["days"]
        source = sync.digest("github", ACCOUNT, "original-node")
        self.store.write("config.json", cfg)
        self.store.write("grant.json", dict(GRANT, config=cfg, source=source, account=sync.digest("github", ACCOUNT)))
        self.local.sync.side_effect = [self.reply("status", *SCOPE), {"enabled": False}]
        with patch.object(sync.sync_github, "resolve", return_value="new-node") as resolve, \
                patch.object(sync.sync_github, "collect") as collect:
            self.assertEqual(self.restart(), 1)
            resolve.assert_called_once_with(self.api, cfg["identifier"])
            collect.assert_not_called()
        self.local.sync.assert_called_with("stop", source, "github", consent=CONSENT)
        self.assertFalse(sync.grant(self.store)["running"])

    def test_stale_or_disabled_consent_never_contacts_provider(self):
        for enabled, consent in ((True, NEW), (False, CONSENT)):
            with self.subTest(enabled=enabled):
                self.local.sync.side_effect = [dict(enabled=enabled, consent=consent)]
                with self.assertRaises(Revoked):
                    sync.poll(self.store, GRANT)
        self.auth.assert_not_called()
        self.assertEqual(self.local.sync.call_args_list, [call("status", *SCOPE)] * 2)

    def test_provider_revocation_suspends_even_when_stop_is_offline(self):
        self.read.side_effect = [(ROW,), Revoked("credential-marker")]
        self.local.sync.side_effect = [self.reply("status", *SCOPE), Problem()]
        self.assertEqual(self.restart(once=False), 0)
        self.local.sync.assert_called_with("stop", *SCOPE, consent=CONSENT)
        self.assertEqual(sync.state(self.store, GRANT)["result"], "suspended")
        self.assertFalse(sync.grant(self.store)["running"])
        self.assertEqual(self.restart(), 1)
        self.auth.assert_called_once()

    def test_stop_during_authorization_prevents_first_scan(self):
        def stop(*args):
            self.store.write("grant.json", dict(GRANT, running=False))
            return self.api, ACCOUNT

        self.auth.side_effect = stop
        self.assertEqual(self.restart(), 1)
        self.read.assert_not_called()
        self.local.sync.assert_called_once_with("status", *SCOPE)
        self.assertIsNone(self.store.read("state.json", optional=True))

    def test_replaced_credentials_or_configuration_prevent_second_scan(self):
        for name, replacement in (("config.json", dict(CONFIG, identifier="other@example.invalid")),
                                  ("provider.json", {"synthetic": "replacement"})):
            with self.subTest(name=name):
                original = self.store.read(name)
                self.read.reset_mock()

                def change(*args):
                    self.store.write(name, replacement)
                    return (ROW,)

                self.read.side_effect = change
                with self.assertRaises(Revoked):
                    sync.poll(self.store, GRANT)
                self.read.assert_called_once()
                self.store.write(name, original)
        self.assertNotIn("apply", [c.args[0] for c in self.local.sync.call_args_list])

    def test_reenabled_source_during_second_scan_keeps_its_own_state(self):
        replacement = dict(GRANT, consent=NEW)
        saved = dict(consent=NEW, result="ok", failures=0, next=START + 300)

        def renew(*args):
            if self.read.call_count == 2:
                self.store.write("grant.json", replacement)
                self.store.write("state.json", saved)
            return (ROW,)

        self.read.side_effect = renew
        self.assertEqual(self.restart(), 1)
        self.assertEqual(sync.grant(self.store), replacement)
        self.assertEqual(self.store.read("state.json"), saved)
        self.local.sync.assert_called_once_with("status", *SCOPE)

    def test_late_apply_receipt_after_removal_does_not_restore_state(self):
        def remove_after_apply(action, *args, **fields):
            receipt = self.reply(action, *args, **fields)
            if action == "apply":
                self.store.delete("grant.json")
                self.store.delete("state.json")
            return receipt

        self.local.sync.side_effect = remove_after_apply
        self.assertEqual(self.restart(), 1)
        self.assertEqual(self.local.sync.call_count, 2)
        self.assertIsNone(sync.grant(self.store))
        self.assertIsNone(self.store.read("state.json", optional=True))
        self.assertNotIn("Sync verified", self.logs.getvalue())

    def test_conflict_forces_fresh_reads_and_version_after_backoff(self):
        self.local.sync.side_effect = [self.reply("status", *SCOPE), Problem(),
                                       dict(enabled=True, consent=CONSENT, version=NEW), {"count": 1}]
        self.read.side_effect = [(), (), (ROW,), (ROW,)]
        self.assertEqual(self.restart(), 1)
        self.assertEqual(self.local.sync.call_count, 2)
        self.clock.time.return_value = sync.state(self.store, GRANT)["next"]
        self.assertEqual(self.restart(), 0)
        self.assertEqual(self.read.call_count, 4)
        self.assertEqual(self.local.sync.call_args.kwargs["version"], NEW)
        self.assertEqual(self.local.sync.call_args.kwargs["events"][0]["title"], ROW.title)


if __name__ == "__main__":
    unittest.main()

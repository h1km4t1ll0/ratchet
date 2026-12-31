"""One private worker talking to a synthetic agenda, across process restarts."""

from contextlib import ExitStack, nullcontext, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from runtime.personal import sync_poll as sync
from runtime.personal.client import Problem, Revoked
from runtime.personal.sync_api import SyncAgenda
from runtime.personal.sync_store import Store


OWNER = dict(tenant="test", username="fake")
CONFIG = sync.config(dict(**OWNER, port=3000, service="calendar", identifier="synthetic@example.invalid", interval=450))
ACCOUNT = "synthetic-subject"
SOURCE = sync.digest("calendar", ACCOUNT, CONFIG["identifier"])
CONSENT = "10000000-0000-4000-8000-000000000001"
VERSION = "20000000-0000-4000-8000-000000000002"
REVISION = "30000000-0000-4000-8000-000000000003"
GRANT = dict(config=CONFIG, source=SOURCE, account=sync.digest("calendar", ACCOUNT), consent=CONSENT, running=True)
START = 1800000000
BLOCKED = dict(status="blocked", seen=START * 1000, next=0)
PRIVATE = "https://example.invalid/private-marker"


class HealthPoll(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.directory = stack.enter_context(TemporaryDirectory(dir=build))
        self.store = stack.enter_context(Store(self.directory))
        self.store.write("config.json", CONFIG)
        self.store.write("grant.json", GRANT)
        self.store.write("provider.json", {"synthetic": PRIVATE})
        self.logs = StringIO()
        stack.enter_context(redirect_stdout(self.logs))
        stack.enter_context(redirect_stderr(self.logs))
        self.clock = stack.enter_context(patch.object(sync, "time"))
        self.clock.time.return_value = START
        self.clock.monotonic.return_value = 10
        self.clock.sleep.side_effect = AssertionError("Unexpected wait")
        stack.enter_context(patch.object(sync, "random")).randint.side_effect = lambda low, high: high
        self.api = Mock()
        self.auth = stack.enter_context(patch.object(sync, "authorize", return_value=(self.api, ACCOUNT)))
        self.scan = stack.enter_context(patch.object(sync, "snapshot", return_value=[]))
        self.server = SyncAgenda(CONFIG["port"], **OWNER)
        self.server._post = Mock(side_effect=self.respond)
        stack.enter_context(patch.object(sync, "session", return_value=nullcontext(self.server)))
        self.link = dict(source=SOURCE, service="calendar", enabled=True, consent=CONSENT, version=VERSION,
                         count=0, checked=None, healthRevision=REVISION, health=None)
        self.writes = []
        self.reject = None

    def tearDown(self):
        for private in (PRIVATE, ACCOUNT, SOURCE, CONFIG["identifier"], CONSENT, VERSION, REVISION):
            self.assertNotIn(private, self.logs.getvalue())
        self.assertNotIn(PRIVATE, repr(self.writes))
        self.assertNotIn(PRIVATE, repr(self.store.read("state.json", optional=True)))

    def restart(self, once=True):
        with Store(self.directory) as reopened:
            return sync.worker(reopened, once=once)

    def respond(self, op, *, action, expected, source, service, **fields):
        self.assertEqual((op, expected, source, service), ("agenda", OWNER, SOURCE, "calendar"))
        if action == "sync-status":
            return self.link.copy()
        self.writes.append((action, fields))
        if action == self.reject:
            raise Problem(PRIVATE)
        self.assertEqual(fields["consent"], self.link["consent"])
        self.assertEqual(fields["version"], self.link["version"])
        seen = int(self.clock.time.return_value * 1000) + 123
        if action == "sync-apply":
            status, delay = "ok", fields["interval"]
            self.link.update(count=len(fields["events"]), checked=seen)
        else:
            self.assertEqual(action, "sync-health")
            self.assertEqual(fields["healthRevision"], self.link["healthRevision"])
            status, delay = fields["status"], fields["delay"]
        if status != "retry":
            self.link["version"] = str(uuid4())
        report = dict(status=status, seen=seen, next=seen + delay * 1000 if delay else 0)
        self.link.update(health=report, healthRevision=str(uuid4()), enabled=status != "blocked")
        return self.link.copy()

    def test_old_server_gets_original_scan_packet_and_no_health_writes(self):
        del self.link["health"], self.link["healthRevision"]

        def legacy(op, *, action, expected, source, service, **fields):
            self.assertEqual((op, expected, source, service), ("agenda", OWNER, SOURCE, "calendar"))
            if action == "sync-status":
                return self.link.copy()
            self.assertEqual(action, "sync-apply")
            self.writes.append((action, fields))
            return dict(self.link, version=str(uuid4()), checked=START * 1000)

        self.server._post.side_effect = legacy
        self.scan.side_effect = [Problem(PRIVATE), [], []]
        self.assertEqual(self.restart(), 1)
        self.assertEqual(self.writes, [])
        self.clock.time.return_value += 540
        self.assertEqual(self.restart(), 0)
        self.assertEqual(self.writes, [("sync-apply", dict(version=VERSION, consent=CONSENT, events=[]))])

    def test_same_retry_delay_on_server_and_disk_then_one_atomic_success(self):
        self.scan.side_effect = [Problem(PRIVATE), Problem(PRIVATE), [], []]
        for failures, delay in ((1, 540), (2, 1080)):
            revision = self.link["healthRevision"]
            self.assertEqual(self.restart(), 1)
            self.assertEqual(self.writes, [("sync-health", dict(version=VERSION, consent=CONSENT,
                                                               healthRevision=revision, status="retry", delay=delay))])
            self.writes.clear()
            due = self.clock.time.return_value + delay
            self.assertEqual(self.store.read("state.json"),
                             dict(consent=CONSENT, result="retry", failures=failures, next=due))
            self.clock.time.return_value = due - 1
            self.assertEqual(self.restart(), 1)
            self.assertEqual(self.auth.call_count, failures)
            self.assertEqual(self.scan.call_count, failures)
            self.assertEqual(self.writes, [])
            self.clock.time.return_value = due
        self.assertEqual(self.restart(), 0)
        self.assertEqual(self.writes, [("sync-apply", dict(version=VERSION, consent=CONSENT, interval=450, events=[]))])
        self.assertEqual(sync.state(self.store, GRANT),
                         dict(result="ok", failures=0, next=self.clock.time.return_value + 450))

    def test_concurrent_retry_does_not_invalidate_an_approved_scan(self):
        def retry(*args, **kwargs):
            if self.scan.call_count == 1:
                report = dict(status="retry", seen=START * 1000, next=(START + 540) * 1000)
                self.link.update(health=report, healthRevision=str(uuid4()))
            return []

        self.scan.side_effect = retry
        self.assertEqual(self.restart(), 0)
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual(self.writes, [("sync-apply", dict(version=VERSION, consent=CONSENT, interval=450, events=[]))])
        self.assertEqual(self.link["health"]["status"], "ok")

    def test_report_conflict_preserves_bounded_backoff_without_replaying(self):
        self.store.write("state.json", dict(consent=CONSENT, result="retry", failures=16, next=START))
        self.reject = "sync-health"
        self.scan.side_effect = Problem(PRIVATE)
        self.assertEqual(self.restart(), 1)
        self.assertEqual(self.writes, [("sync-health", dict(version=VERSION, consent=CONSENT, healthRevision=REVISION,
                                                           status="retry", delay=21900))])
        self.assertEqual(sync.state(self.store, GRANT), dict(result="retry", failures=16, next=START + 21900))
        self.clock.time.return_value += 21899
        self.assertEqual(self.restart(), 1)
        self.scan.assert_called_once()
        self.assertEqual(len(self.writes), 1)

    def test_ambiguous_apply_never_overwrites_a_possible_success_with_retry(self):
        def lose_reply(op, *, action, **data):
            receipt = self.respond(op, action=action, **data)
            if action == "sync-apply":
                raise Problem(PRIVATE)
            return receipt

        self.server._post.side_effect = lose_reply
        self.assertEqual(self.restart(), 1)
        self.assertEqual(self.link["health"]["status"], "ok")
        self.assertEqual(self.writes, [("sync-apply", dict(version=VERSION, consent=CONSENT, interval=450, events=[]))])
        self.assertEqual(sync.state(self.store, GRANT), dict(result="retry", failures=1, next=START + 540))

    def assert_suspended(self):
        self.assertFalse(sync.grant(self.store)["running"])
        self.assertEqual(sync.state(self.store, GRANT)["result"], "suspended")
        self.clock.time.return_value += 86400
        self.assertEqual(self.restart(), 1)

    def interrupt_report(self, op, *, action, **data):
        if action == "sync-health":
            raise KeyboardInterrupt
        return self.respond(op, action=action, **data)

    def test_retry_deadline_survives_interruption_while_sending_report(self):
        self.scan.side_effect = Problem(PRIVATE)
        self.server._post.side_effect = self.interrupt_report
        with self.assertRaises(KeyboardInterrupt):
            self.restart()
        self.assertEqual(self.store.read("state.json"),
                         dict(consent=CONSENT, result="retry", failures=1, next=START + 540))
        self.clock.time.return_value += 539
        self.assertEqual(self.restart(), 1)
        self.auth.assert_called_once()
        self.scan.assert_called_once()

    def test_restoring_an_old_running_flag_never_resumes_a_suspended_consent(self):
        self.store.write("state.json", dict(consent=CONSENT, result="suspended", failures=0, next=START))
        self.assertEqual(self.restart(once=False), 0)
        self.assert_suspended()
        self.assertEqual(sync.state(self.store, GRANT)["next"], 0)
        self.server._post.assert_not_called()
        self.auth.assert_not_called()

    def test_inconsistent_retry_state_cannot_bypass_the_restart_delay(self):
        self.store.write("state.json", dict(consent=CONSENT, result="retry", failures=0, next=START + 300))
        with self.assertRaises(Problem):
            self.restart()
        self.server._post.assert_not_called()
        self.auth.assert_not_called()

    def test_suspension_survives_interruption_while_sending_report(self):
        self.scan.side_effect = Revoked(PRIVATE)
        self.server._post.side_effect = self.interrupt_report
        with self.assertRaises(KeyboardInterrupt):
            self.restart()
        self.assert_suspended()
        self.auth.assert_called_once()
        self.scan.assert_called_once()

    def test_expired_provider_grant_blocks_without_disabling_or_reauthorizing(self):
        self.auth.side_effect = Revoked(PRIVATE)
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.auth.assert_called_once()
        self.scan.assert_not_called()
        self.assertEqual(self.writes, [("sync-health", dict(version=VERSION, consent=CONSENT, healthRevision=REVISION,
                                                           status="blocked", delay=0))])

    def test_revocation_remains_suspended_when_reporting_fails(self):
        self.reject = "sync-health"
        self.scan.side_effect = [[], Revoked(PRIVATE)]
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.auth.assert_called_once()
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual(self.writes, [("sync-health", dict(version=VERSION, consent=CONSENT, healthRevision=REVISION,
                                                           status="blocked", delay=0))])

    def test_revocation_during_credential_prompt_prevents_authorization(self):
        def slow_lookup(*args):
            self.link.update(enabled=False, version=str(uuid4()))
            return {"synthetic": PRIVATE}

        with patch.object(sync, "credential", side_effect=slow_lookup):
            self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.auth.assert_not_called()
        self.assertEqual(self.writes, [])

    def test_old_server_revocation_is_checked_by_each_remote_request(self):
        del self.link["health"], self.link["healthRevision"]

        def first_page(api, *args):
            api.before_read()
            self.link.update(enabled=False, version=str(uuid4()))
            api.before_read()
            self.fail("A revoked grant cannot read the next page.")

        self.scan.side_effect = first_page
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.scan.assert_called_once()
        self.assertEqual(self.writes, [])

    def test_store_failure_is_not_reported_as_a_scheduled_retry_or_successful_exit(self):
        self.scan.side_effect = Problem(PRIVATE)
        with patch.object(sync, "_save", side_effect=Problem("Unable to persist.")), self.assertRaises(Problem):
            self.restart(once=False)
        self.assertEqual(self.writes, [])

    def test_already_blocked_source_never_contacts_provider(self):
        self.link.update(enabled=False, health=BLOCKED)
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.auth.assert_not_called()
        self.scan.assert_not_called()
        self.assertEqual(self.writes, [])

    def test_disabled_during_scheduled_wait_prevents_next_authorization(self):
        def disable(seconds):
            self.assertLessEqual(seconds, 2)
            self.assertEqual(self.clock.sleep.call_count, 1)
            self.clock.time.return_value += 450
            self.link.update(enabled=False, health=None, healthRevision=str(uuid4()), version=str(uuid4()))

        self.clock.sleep.side_effect = disable
        self.assertEqual(self.restart(once=False), 0)
        self.assert_suspended()
        self.auth.assert_called_once()
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual([action for action, fields in self.writes], ["sync-apply"])

    def test_lost_status_before_a_page_stops_reads_and_defers_locally(self):
        def outage(api, *args, **kwargs):
            self.server._post.side_effect = Problem(PRIVATE)
            api.before_read()
            self.fail("Provider read continued without fresh consent evidence.")

        self.scan.side_effect = outage
        self.assertEqual(self.restart(), 1)
        self.scan.assert_called_once()
        self.assertEqual(sync.state(self.store, GRANT), dict(result="retry", failures=1, next=START + 540))
        self.assertTrue(all(call.kwargs["action"] == "sync-status" for call in self.server._post.call_args_list))

    def test_server_disabled_between_snapshots_prevents_second_scan(self):
        def disable(*args, **kwargs):
            self.link.update(enabled=False, version=str(uuid4()))
            return []

        self.scan.side_effect = disable
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.scan.assert_called_once()
        self.assertEqual(self.writes, [])

    def test_new_consent_during_authorization_fences_first_snapshot(self):
        def replace(*args, **kwargs):
            self.link.update(consent=str(uuid4()), version=str(uuid4()))
            return self.api, ACCOUNT

        self.auth.side_effect = replace
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.scan.assert_not_called()
        self.assertEqual(self.writes, [])

    def test_remote_block_interrupts_page_reads_inside_a_snapshot(self):
        pages = []

        def page(api, *args, **kwargs):
            api.before_read()
            pages.append(1)
            self.link.update(enabled=False, health=BLOCKED, healthRevision=str(uuid4()), version=str(uuid4()))
            api.before_read()
            pages.append(2)
            return []

        self.scan.side_effect = page
        self.assertEqual(self.restart(), 1)
        self.assert_suspended()
        self.assertEqual(pages, [1])
        self.assertEqual(self.writes, [])

    def test_local_replacement_cannot_publish_or_save_late_provider_failure(self):
        replacement = dict(GRANT, consent=str(uuid4()))

        def replace(*args, **kwargs):
            self.store.write("grant.json", replacement)
            raise Problem(PRIVATE)

        self.scan.side_effect = replace
        self.assertEqual(self.restart(), 1)
        self.assertEqual(sync.grant(self.store), replacement)
        self.assertIsNone(self.store.read("state.json", optional=True))
        self.assertEqual(self.writes, [])

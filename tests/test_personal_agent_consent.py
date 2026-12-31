"""Offline checks for installing a login job against an already verified grant."""

from contextlib import ExitStack, nullcontext
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, call, patch

from runtime.personal import connect_store, sync_agent_consent as consent, sync_poll
from runtime.personal.client import Problem, Revoked
from runtime.personal.sync_api import config, digest
from runtime.personal.sync_store import Store


CFG = config(dict(tenant="studio", username="tester", port=17341, service="drive", identifier="fixture-folder"))
SUBJECT = "fixture-account"
SOURCE = digest("drive", SUBJECT, CFG["identifier"])
GRANT = "10000000-0000-4000-8000-000000000001"
VERSION = "20000000-0000-4000-8000-000000000002"
NEW = "30000000-0000-4000-8000-000000000003"
SAVED = dict(consent=GRANT, result="ok", failures=0, next=1800000900)
STATUS = dict(consent=GRANT, enabled=True, checked=1800000000000, version=VERSION)
PASSWORD = dict(password="synthetic-local-password")
PROVIDER = dict(client_id="synthetic-id", client_secret="synthetic-secret", refresh_token="synthetic-refresh")


class AgentConsent(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.directory = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        self.store = stack.enter_context(Store(self.directory))
        stack.enter_context(self.store.lock("worker.lock"))
        self.record = dict(config=CFG, account=digest("drive", SUBJECT), source=SOURCE, consent=GRANT, running=True)
        self.store.write("config.json", CFG)
        self.store.write("grant.json", self.record)
        self.store.write("state.json", SAVED)
        self.store.write("provider.json", PROVIDER)
        self.store.write("ratchet.json", PASSWORD)
        blocked = AssertionError("Unexpected external access")
        stack.enter_context(patch("socket.socket", side_effect=blocked))
        self.keychain = stack.enter_context(patch.object(connect_store.connect_keychain, "read", side_effect=blocked))
        self.local = Mock()
        self.local.sync.return_value = STATUS
        self.login = stack.enter_context(patch.object(consent, "authenticated", return_value=nullcontext(self.local)))
        self.api = Mock()
        self.authorize = stack.enter_context(patch.object(sync_poll, "authorize", side_effect=self.authorize_user))
        self.metadata = stack.enter_context(patch.object(sync_poll.sync_drive, "verify", side_effect=self.inspect))
        self.imports = stack.enter_context(patch.object(sync_poll, "snapshot", side_effect=blocked))

    def authorize_user(self, service, credentials, before_read, **kwargs):
        before_read()
        return self.api, SUBJECT

    def inspect(self, api, identifier):
        api.before_read()

    def bind(self):
        bound = dict(backend="keychain", account=self.record["account"], source=SOURCE, nonce="d" * 64)
        self.record["binding"] = bound["binding"] = connect_store._binding(self.directory, CFG, bound)
        self.store.write("connection.json", bound)
        self.store.write("grant.json", self.record)
        self.store.delete("provider.json")
        self.store.delete("ratchet.json")

    def snapshot(self):
        return {p.name: p.read_bytes() for p in self.directory.iterdir()}

    def tearDown(self):
        self.imports.assert_not_called()
        for request in self.local.sync.call_args_list:
            self.assertIn(request, (call("status", SOURCE, "drive"), call("status", self.record["source"], "drive")))

    def test_preview_reads_no_credentials_not_even_for_keychain(self):
        self.bind()
        before = self.snapshot()
        consent.ready(self.store, self.record)
        self.assertEqual(self.snapshot(), before)
        self.keychain.assert_not_called()
        self.login.assert_not_called()
        self.authorize.assert_not_called()
        self.store.delete("connection.json")
        with self.assertRaises(Problem):
            consent.ready(self.store, self.record)

    def test_never_install_a_missing_changed_stopped_or_unsuccessful_grant(self):
        with self.assertRaises(Problem):
            consent.ready(self.store, None)
        for name, value in (("grant.json", None), ("grant.json", dict(self.record, running=False)),
                            ("grant.json", dict(self.record, consent=NEW)), ("config.json", dict(CFG, port=17342)),
                            ("state.json", None), ("state.json", dict(SAVED, consent=NEW)),
                            ("state.json", dict(SAVED, result="suspended")),
                            ("state.json", dict(SAVED, result="retry", failures=1))):
            original = self.store.read(name)
            if value is None:
                self.store.delete(name)
            else:
                self.store.write(name, value)
            with self.subTest(name=name, value=value), self.assertRaises(Problem):
                consent.verify(self.store, self.record)
            self.store.write(name, original)
        self.login.assert_not_called()
        self.authorize.assert_not_called()

    def test_legacy_and_health_aware_servers_verify_only_the_bound_metadata(self):
        report = dict(status="ok", seen=STATUS["checked"], next=STATUS["checked"] + 900000)
        for current in (STATUS, dict(STATUS, healthRevision=NEW, health=report)):
            self.local.sync.return_value = current
            before = self.snapshot()
            consent.verify(self.store, self.record)
            self.assertEqual(before, self.snapshot())
        self.assertEqual(self.login.call_args_list, [call(CFG, PASSWORD)] * 2)
        self.assertEqual(self.metadata.call_args_list, [call(self.api, CFG["identifier"])] * 2)
        self.assertGreaterEqual(self.local.sync.call_count, 8)

    def test_connected_credentials_and_expected_scope_are_preserved(self):
        self.bind()
        self.keychain.side_effect = None
        self.keychain.return_value = json.dumps(dict(binding=self.record["binding"], provider=PROVIDER,
                                                    ratchet=PASSWORD)).encode()
        consent.verify(self.store, self.record)
        self.assertEqual(self.authorize.call_args.kwargs, {"connected": True})
        self.assertEqual(self.authorize.call_args.args[:2], ("drive", PROVIDER))
        self.metadata.assert_called_once()

    def test_refused_or_unconfirmed_server_grant_never_reaches_provider(self):
        for changed in (dict(enabled=False), dict(consent=NEW), dict(checked=None),
                        dict(health={"status": "blocked"}), dict(health={"status": "retry"})):
            self.local.sync.return_value = dict(STATUS, **changed)
            with self.subTest(changed=changed), self.assertRaises(Problem):
                consent.verify(self.store, self.record)
        self.authorize.assert_not_called()

    def test_account_swap_stops_before_metadata_and_source_swap_prevents_registration(self):
        self.authorize.side_effect = None
        self.authorize.return_value = self.api, "replacement"
        with self.assertRaises(Revoked):
            consent.verify(self.store, self.record)
        self.metadata.assert_not_called()
        self.record["source"] = "b" * 64
        self.store.write("grant.json", self.record)
        self.authorize.return_value = self.api, SUBJECT
        with self.assertRaises(Problem):
            consent.verify(self.store, self.record)

    def test_each_provider_request_is_guarded_and_the_final_response_is_rechecked(self):
        for changed in (dict(version=NEW), dict(consent=NEW), dict(enabled=False),
                        dict(healthRevision=NEW, health={"status": "retry"})):
            for position in (1, 2, 3):
                self.local.sync.side_effect = [STATUS] * position + [dict(STATUS, **changed)]
                with self.subTest(position=position, changed=changed), self.assertRaises(Problem):
                    consent.verify(self.store, self.record)

    def test_keychain_prompt_cannot_outlive_server_revocation(self):
        self.bind()
        reached_provider = []

        def read(key):
            if self.keychain.call_count == 3:
                self.local.sync.return_value = dict(STATUS, enabled=False)
            return json.dumps(dict(binding=self.record["binding"], provider=PROVIDER, ratchet=PASSWORD)).encode()

        def guarded_login(service, credentials, before_read, **kwargs):
            before_read()
            reached_provider.append(True)
            return self.api, SUBJECT

        self.keychain.side_effect = read
        self.authorize.side_effect = guarded_login
        with self.assertRaises(Revoked):
            consent.verify(self.store, self.record)
        self.assertFalse(reached_provider)
        self.metadata.assert_not_called()

    def test_password_change_while_waiting_for_server_prevents_next_provider_read(self):
        def status(*args):
            if self.local.sync.call_count == 2:
                self.store.write("ratchet.json", dict(password="replacement-local-password"))
            return STATUS

        self.local.sync.side_effect = status
        with self.assertRaises(Problem):
            consent.verify(self.store, self.record)
        self.metadata.assert_not_called()

    def test_local_changes_during_provider_review_abort_without_reapproval(self):
        for name, value in (("grant.json", dict(self.record, running=False)),
                            ("provider.json", dict(PROVIDER, refresh_token="replacement")),
                            ("ratchet.json", dict(password="replacement-local-password")),
                            ("state.json", dict(SAVED, result="suspended"))):
            original = self.store.read(name)
            self.metadata.side_effect = lambda *args: self.store.write(name, value)
            with self.subTest(name=name), self.assertRaises(Problem) as failure:
                consent.verify(self.store, self.record)
            self.assertNotIn("replacement", str(failure.exception))
            self.assertEqual(self.store.read(name), value)
            self.store.write(name, original)

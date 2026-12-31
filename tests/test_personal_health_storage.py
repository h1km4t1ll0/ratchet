"""A stopped browser connection can replace one credential bundle without resuming sync."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from runtime.personal import connect_store as links
from runtime.personal.client import Problem
from runtime.personal.sync_api import config, digest
from runtime.personal.sync_store import Store


OLD_PASSWORD = "old-fixture-password"
PASSWORD = "new-fixture-password"
GITHUB = dict(token="gho_fixture_new_token")
GOOGLE = dict(client_id="fixture.apps.googleusercontent.com", client_secret="fixture-secret",
              refresh_token="fixture-refresh-token")


class CredentialReplacement(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        for target in ("socket.socket", "http.client.HTTPConnection", "http.client.HTTPSConnection"):
            stack.enter_context(patch(target, side_effect=AssertionError("Unexpected network access")))
        self.keychain = stack.enter_context(patch.object(links, "connect_keychain"))
        self.items = {}
        self.keychain.put.side_effect = self.items.__setitem__
        self.keychain.read.side_effect = self.items.__getitem__
        self.keychain.update.side_effect = self.items.__setitem__
        self.output = StringIO()
        stack.enter_context(redirect_stdout(self.output))
        stack.enter_context(redirect_stderr(self.output))

    def prepare(self, backend="files", service="github", granted=True):
        self.path = self.home / (".ratchet-sync-" + service + backend)
        identifier = {"github": "owner/repo", "calendar": "fixture@example.invalid", "drive": "folder-id"}[service]
        self.cfg = config(dict(tenant="studio", username="tester", port=17341, service=service, identifier=identifier))
        account = digest(service, "fixture-owner")
        source = digest(service, "fixture-owner", "repo-id" if service == "github" else identifier)
        self.old = (dict(token="gho_fixture_old_token") if service == "github"
                    else dict(GOOGLE, refresh_token="fixture-old-refresh"))
        links.publish(self.path, self.cfg, self.old, OLD_PASSWORD, account, source, backend)
        with Store(self.path) as store, store.lock("worker.lock"), store.lock("control.lock"):
            self.record = links.connection(store, self.cfg)
            self.key = self.record["binding"]
            self.reviewed = dict(binding=self.key, provider=self.old, ratchet=dict(password=OLD_PASSWORD))
            if granted:
                self.grant = dict(config=self.cfg, binding=self.key, account=account, source=source,
                                  consent=str(uuid4()), running=False)
                store.write("grant.json", self.grant)
                store.write("state.json", dict(consent=self.grant["consent"], result="suspended", failures=0, next=0))
        self.keychain.reset_mock()

    def replace(self, provider=GITHUB, password=PASSWORD, **checks):
        with Store(self.path) as store, store.lock("worker.lock"), store.lock("control.lock"):
            checks.setdefault("expected", self.reviewed)
            links.replace_credentials(store, self.cfg, self.record, provider, password, **checks)
            self.reviewed = dict(binding=self.key, provider=provider, ratchet=dict(password=password))

    def files(self):
        return {p.name: p.read_bytes() for p in self.path.iterdir()}

    def redacted(self, error="", *, metadata=""):
        visible = self.output.getvalue() + error
        self.assertNotIn(self.key, visible)
        for secret in (OLD_PASSWORD, PASSWORD, *self.old.values(), *GITHUB.values(), *GOOGLE.values()):
            self.assertNotIn(secret, visible + metadata)

    def rejected(self, **args):
        before = self.files(), self.items.copy()
        with self.assertRaises(Problem) as failure:
            self.replace(**args)
        self.redacted(str(failure.exception))
        self.assertEqual((self.files(), self.items), before)
        self.keychain.put.assert_not_called()
        self.keychain.delete.assert_not_called()

    def reopened(self, provider, password):
        with Store(self.path) as store:
            self.assertEqual(links.connection(store, self.cfg), self.record)
            self.assertEqual(links.credential(store, self.cfg, "provider"), provider)
            self.assertEqual(links.credential(store, self.cfg, "ratchet"), {"password": password})

    def test_file_replacement_is_atomic_and_keeps_stopped_grant_and_state(self):
        self.prepare()
        before = self.files()
        path = self.path / "secrets.json"
        with path.open("rb") as old:
            self.replace()
            self.assertEqual(old.read(), before.pop("secrets.json"))
        after = self.files()
        self.assertEqual(json.loads(after.pop("secrets.json")),
                         dict(binding=self.key, provider=GITHUB, ratchet=dict(password=PASSWORD)))
        self.assertEqual(after, before)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.reopened(GITHUB, PASSWORD)
        self.assertFalse(self.keychain.mock_calls)
        self.redacted()

    def test_file_publish_failure_keeps_previous_pair_and_removes_pending_data(self):
        self.prepare()
        with patch("runtime.personal.sync_store.os.replace", side_effect=OSError(PASSWORD)) as publish:
            self.rejected()
            publish.assert_called_once()
        self.reopened(self.old, OLD_PASSWORD)
        self.assertFalse(self.keychain.mock_calls)

    def test_keychain_updates_exact_item_once_without_writing_any_files(self):
        self.prepare("keychain", "drive")
        before = self.files()
        self.replace(GOOGLE, expected=json.loads(self.items[self.key]))
        self.keychain.update.assert_called_once()
        key, raw = self.keychain.update.call_args.args
        self.assertEqual(self.items, {self.key: raw})
        self.assertEqual(key, self.key)
        self.assertEqual(json.loads(raw), dict(binding=self.key, provider=GOOGLE, ratchet=dict(password=PASSWORD)))
        self.keychain.put.assert_not_called()
        self.keychain.delete.assert_not_called()
        self.assertEqual(before, self.files())
        self.reopened(GOOGLE, PASSWORD)
        self.redacted(metadata=b"".join(before.values()).decode())

    def test_keychain_denial_never_deletes_recreates_or_falls_back_to_files(self):
        self.prepare("keychain")
        self.keychain.update.side_effect = Problem("Keychain denied update.")
        self.rejected()
        self.keychain.update.assert_called_once()
        self.reopened(self.old, OLD_PASSWORD)

    def test_missing_or_unrelated_keychain_item_is_never_overwritten(self):
        self.prepare("keychain")
        bundle = json.loads(self.items[self.key])
        for raw in (b"{}", b"invalid json", json.dumps(dict(bundle, binding="0" * 64)).encode()):
            self.items[self.key] = raw
            self.rejected()
        self.items.clear()
        self.keychain.read.side_effect = Problem("Keychain item missing.")
        self.rejected()
        self.keychain.update.assert_not_called()

    def test_missing_or_untrusted_file_never_uses_manual_credentials(self):
        self.prepare()
        with Store(self.path) as store:
            store.write("provider.json", self.old)
            store.write("ratchet.json", dict(password=OLD_PASSWORD))
            bundle = store.read("secrets.json")
            for change in (dict(binding="0" * 64), dict(provider=None), dict(ratchet=None)):
                store.write("secrets.json", dict(bundle, **change))
                self.rejected()
            store.write("secrets.json", bundle)
            path = self.path / "secrets.json"
            path.chmod(0o640)
            self.rejected()
            path.unlink()
            self.rejected()
        self.assertFalse(self.keychain.mock_calls)

    def test_changed_binding_storage_config_and_grant_cannot_replace(self):
        self.prepare("keychain")
        with Store(self.path) as store:
            for name, changes in (
                ("connection.json", (dict(backend="files"), dict(nonce="a" * 64), dict(account="b" * 64))),
                ("config.json", (dict(tenant="other"), dict(username="other"), dict(interval=300))),
                ("grant.json", (dict(running=True), dict(binding="c" * 64), dict(account="d" * 64),
                                dict(source="e" * 64), dict(config=dict(self.cfg, port=17342)), dict(consent=None))),
            ):
                original = store.read(name)
                for change in changes:
                    with self.subTest(name=name, change=change):
                        store.write(name, dict(original, **change))
                        self.rejected()
                store.write(name, original)
            store.delete("connection.json")
            self.rejected()
        self.keychain.update.assert_not_called()

    def test_stale_review_cannot_choose_a_new_backend_or_source(self):
        self.prepare("keychain", granted=False)
        reviewed = self.record
        for change in (dict(backend="files"), dict(source="f" * 64), dict(binding="a" * 64)):
            self.record = dict(reviewed, **change)
            self.rejected()
        self.keychain.update.assert_not_called()

    def test_replaced_grant_while_waiting_for_keychain_aborts_update(self):
        self.prepare("keychain")
        renewed = dict(self.grant, consent=str(uuid4()))
        original = self.items.copy()

        def during_read(key):
            with Store(self.path) as store:
                store.write("grant.json", renewed)
            return self.items[key]

        self.keychain.read.side_effect = during_read
        with self.assertRaises(Problem) as failure:
            self.replace()
        self.redacted(str(failure.exception))
        self.assertEqual(self.items, original)
        self.keychain.update.assert_not_called()
        self.keychain.put.assert_not_called()
        self.keychain.delete.assert_not_called()
        with Store(self.path) as store:
            self.assertEqual(store.read("grant.json"), renewed)

    def test_changed_credentials_since_review_are_never_overwritten(self):
        self.prepare()
        self.rejected(expected=None)
        with Store(self.path) as store:
            reviewed = store.read("secrets.json")
            for change in (dict(provider=dict(token="gho_another_fixture")), dict(ratchet=dict(password=PASSWORD))):
                store.write("secrets.json", dict(reviewed, **change))
                self.rejected(expected=reviewed)
        self.assertFalse(self.keychain.mock_calls)

    def test_rejects_bad_provider_shape_token_and_password_before_overwrite(self):
        self.prepare("keychain")
        for provider in (None, {}, GOOGLE, dict(GITHUB, scope="read"), dict(token=1), dict(token="gho_short"),
                         dict(token="ghp_wrong_token"), dict(token="gho_fixture bad"),
                         dict(token="gho_fixture\nheader"), dict(token="gho_" + "x" * 4096)):
            self.rejected(provider=provider)
        for password in (None, 42, "a" * 11, "a" * 73, "é" * 37):
            self.rejected(password=password)
        self.keychain.update.assert_not_called()
        self.prepare("files", "drive")
        for provider in (GITHUB, dict(GOOGLE, access_token="extra"), dict(GOOGLE, client_secret=""),
                         dict(GOOGLE, refresh_token="bad token"), dict(client_id=GOOGLE["client_id"])):
            self.rejected(provider=provider)

    def test_never_enabled_calendar_does_not_create_grant_at_password_limits(self):
        self.prepare("files", "calendar", granted=False)
        for password in ("x" * 12, "é" * 36):
            self.replace(GOOGLE, password)
            self.reopened(GOOGLE, password)
            self.assertFalse((self.path / "grant.json").exists())
            self.assertFalse((self.path / "state.json").exists())
        self.assertFalse(self.keychain.mock_calls)

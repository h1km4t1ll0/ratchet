"""Private host connection storage with a synthetic Keychain and local-only deletion."""

from contextlib import ExitStack, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from runtime.personal import connect_store as links, sync_poll
from runtime.personal.client import Problem, Revoked
from runtime.personal.sync_api import config, digest
from runtime.personal.sync_store import Store


CFG = config(dict(tenant="studio", username="tester", port=17341, service="github", identifier="name/repo"))
PROVIDER = {"token": "gho_fake_offline_token"}
PASSWORD = "fixture-local-password"
ACCOUNT = digest("github", "U_fixture")
SOURCE = digest("github", "U_fixture", "R_fixture")


class ConnectionStorage(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        self.path = self.home / ".ratchet-sync-work"
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        stack.enter_context(patch("socket.socket", side_effect=AssertionError("Unexpected network access")))
        self.keychain = stack.enter_context(patch.object(links, "connect_keychain"))
        self.items = {}
        self.keychain.put.side_effect = self.items.__setitem__
        self.keychain.read.side_effect = self.items.__getitem__
        self.keychain.delete.side_effect = self.items.pop
        self.out = StringIO()
        stack.enter_context(redirect_stdout(self.out))
        stack.enter_context(patch.object(self.out, "isatty", return_value=True))
        stack.enter_context(patch("sys.stdin.isatty", return_value=True))

    def publish(self, backend="keychain"):
        links.publish(self.path, CFG, PROVIDER, PASSWORD, ACCOUNT, SOURCE, backend)

    def bind(self, store, running=True):
        record = links.connection(store, CFG)
        granted = dict(config=CFG, account=ACCOUNT, source=SOURCE, consent=str(uuid4()),
                       binding=record["binding"], running=running)
        store.write("grant.json", granted)
        return granted

    def forget(self, store, reply="FORGET"):
        with patch("builtins.input", return_value=reply):
            self.assertEqual(links.forget(store), 0)

    def test_keychain_reference_survives_restart_and_forget_is_explicit(self):
        self.publish()
        key, = self.items
        self.assertRegex(key, "^[a-f0-9]{64}$")
        self.assertEqual({p.name for p in self.path.iterdir()}, {"config.json", "connection.json"})
        with Store(self.path) as store:
            self.assertEqual(links.credential(store, CFG, "provider"), PROVIDER)
            self.assertEqual(links.credential(store, CFG, "ratchet"), {"password": PASSWORD})
            self.forget(store, "")
            self.assertIn(key, self.items)
            visible = self.out.getvalue() + "".join(p.read_text() for p in self.path.iterdir())
            for secret in (PASSWORD, PROVIDER["token"]):
                self.assertNotIn(secret, visible)
        with Store(self.path) as reopened:
            self.forget(reopened)
            self.assertFalse(self.items)
            self.assertIsNone(reopened.read("connection.json", optional=True))
            self.assertEqual(reopened.read("config.json"), CFG)

    def test_binding_is_checked_before_keychain_access(self):
        self.publish()
        with Store(self.path) as store:
            for change in (dict(tenant="other"), dict(username="other"), dict(identifier="name/other"),
                           dict(service="drive"), dict(port=31741), dict(interval=300)):
                with self.assertRaises(Revoked):
                    links.credential(store, dict(CFG, **change), "ratchet")
            record = links.connection(store, CFG)
            for field in ("account", "source", "nonce", "binding"):
                store.write("connection.json", {**record, field: "0" * 64})
                with self.assertRaises(Revoked):
                    links.credential(store, CFG, "provider")
            store.write("connection.json", record)
            moved = self.path.rename(self.home / ".ratchet-sync-other")
            self.path.mkdir(mode=0o700)
            with self.assertRaises(Problem):
                links.credential(store, CFG, "provider")
            with Store(moved) as other, self.assertRaises(Revoked):
                links.credential(other, CFG, "ratchet")
        self.keychain.read.assert_not_called()

    def test_browser_grant_never_uses_manual_credentials_when_reference_disappears(self):
        self.publish()
        with Store(self.path) as store:
            grant = self.bind(store)
            store.write("provider.json", PROVIDER)
            store.write("ratchet.json", dict(password=PASSWORD))
            store.delete("connection.json")
            with patch.object(sync_poll, "session") as session, self.assertRaises(Revoked):
                sync_poll.poll(store, grant)
            session.assert_not_called()

    def test_keychain_error_never_downgrades_or_erases_an_existing_item(self):
        self.keychain.put.side_effect = Problem("Synthetic refusal")
        with self.assertRaises(Problem):
            self.publish()
        self.assertFalse(self.path.exists())
        self.keychain.delete.assert_not_called()
        self.path.mkdir(mode=0o700)
        with self.assertRaises(FileExistsError):
            self.publish("files")
        self.assertEqual(list(self.path.iterdir()), [])

    def test_interrupt_after_keychain_add_keeps_a_recoverable_reference(self):
        def interrupt(key, data):
            self.items[key] = data
            raise KeyboardInterrupt
        self.keychain.put.side_effect = interrupt
        with self.assertRaisesRegex(Problem, "forget"):
            self.publish()
        self.assertEqual(len(self.items), 1)
        with Store(self.path) as store:
            self.forget(store)
        self.assertFalse(self.items)

    def test_local_only_forget_requires_disabled_grant_and_separate_warning(self):
        self.publish("files")
        with Store(self.path) as store:
            secret = self.path / "secrets.json"
            self.assertEqual(secret.stat().st_mode & 0o777, 0o600)
            self.assertEqual(links.credential(store, CFG, "provider"), PROVIDER)
            record = self.bind(store)
            with self.assertRaises(Problem), patch("builtins.input", return_value="FORGET LOCAL"):
                links.forget(store)
            store.write("grant.json", dict(record, running=False))
            self.forget(store)
            self.assertTrue(secret.exists())
            self.assertIn("server consent", self.out.getvalue())
            self.forget(store, "FORGET LOCAL")
            self.assertFalse(secret.exists())
            self.assertIsNone(sync_poll.grant(store))
        self.keychain.delete.assert_not_called()

    def test_malformed_or_swapped_keychain_bundle_is_rejected(self):
        self.publish()
        key, = self.items
        bundle = json.loads(self.items[key])
        with Store(self.path) as store:
            for value in (b"{}", b"not-json", b'{"a":1,"a":2}', json.dumps(dict(bundle, binding="0"*64)).encode()):
                self.items[key] = value
                with self.assertRaises(Problem):
                    links.credential(store, CFG, "provider")
        self.assertNotIn(PASSWORD, self.out.getvalue())

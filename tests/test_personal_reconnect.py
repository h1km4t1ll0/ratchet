"""Offline recovery of one stopped, browser-bound account without granting reads."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from runtime.personal import connect, connect_store, sync
from runtime.personal.client import Problem, Revoked
from runtime.personal.sources import FOLDER, Source
from runtime.personal.sync_api import config, digest
from runtime.personal.sync_reconnect import reconnect
from runtime.personal.sync_store import Store


SUBJECT = "fixture-owner"
OLD_PASSWORD, PASSWORD = "fixture-old-password", "fixture-new-password"
OLD_PROVIDER, NEW_PROVIDER = {"token": "gho_old_fixture"}, {"token": "gho_new_fixture"}
GOOGLE = dict(client_id="fixture.apps.googleusercontent.com", client_secret="fixture-secret",
              refresh_token="fixture-new-refresh")
SELECT = connect._select
CHOICES = {
    "calendar": Source("calendar", "calendar@example.invalid", "Meetings", "UTC"),
    "drive": Source("drive", "folder-id", "Plans"),
    "github": Source("github", "R_fixture", "Name/Project"),
}


class Reconnect(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        block = AssertionError("Unexpected external access")
        stack.enter_context(patch("socket.socket", side_effect=block))
        stack.enter_context(patch.object(connect.connect_loopback, "_open", side_effect=block))
        self.keychain = stack.enter_context(patch.object(connect_store, "connect_keychain"))
        self.items = {}
        self.keychain.put.side_effect = self.items.__setitem__
        self.keychain.read.side_effect = self.items.__getitem__
        self.keychain.update.side_effect = self.items.__setitem__
        self.select = stack.enter_context(patch.object(connect, "_select"))
        self.secret = stack.enter_context(patch("getpass.getpass", return_value=PASSWORD))
        self.replace = stack.enter_context(patch.object(connect_store, "replace_credentials",
                                                         wraps=connect_store.replace_credentials))
        self.post = stack.enter_context(patch("runtime.personal.client.Agenda._post", autospec=True,
                                              side_effect=self.local))
        self.ops = []
        self.owner = dict(tenant="studio", username="tester")
        self.current_owner = self.owner
        self.prepare()

    def prepare(self, service="drive", backend="files"):
        self.path = self.home / (".ratchet-sync-" + service + backend)
        self.choice = CHOICES[service]
        identifier = self.choice.label if service == "github" else self.choice.identifier
        self.cfg = config(dict(self.owner, port=17341, service=service, identifier=identifier))
        account = digest(service, SUBJECT)
        source = digest(service, SUBJECT, self.choice.identifier)
        self.receipt = dict(service=service, source=source, version=str(uuid4()), consent=str(uuid4()),
                            enabled=False, count=3, checked=1800000000000)
        self.old = OLD_PROVIDER if service == "github" else dict(GOOGLE, refresh_token="fixture-old-refresh")
        self.new = NEW_PROVIDER if service == "github" else GOOGLE
        connect_store.publish(self.path, self.cfg, self.old, OLD_PASSWORD, account, source, backend)
        with Store(self.path) as store:
            self.bound = connect_store.connection(store, self.cfg)
            self.grant = dict(config=self.cfg, binding=self.bound["binding"], account=account, source=source,
                              consent=self.receipt["consent"], running=False)
            store.write("grant.json", self.grant)
            store.write("state.json", dict(consent=self.grant["consent"], result="suspended", failures=0, next=0))
        self.api = Mock()
        metadata = dict(id=self.choice.identifier)
        if service == "drive":
            self.api.get.return_value = dict(metadata, name=self.choice.label, trashed=False, mimeType=FOLDER,
                                             capabilities=dict(canListChildren=True))
        if service == "calendar":
            self.api.get.return_value = dict(metadata, summary=self.choice.label, accessRole="owner", timeZone="UTC")
        if service == "github":
            self.api.query.return_value = dict(viewer=dict(id=SUBJECT), repository=dict(
                metadata, nameWithOwner=self.choice.label, isPrivate=False, hasIssuesEnabled=True, owner=dict(id=SUBJECT)))
        self.select.return_value = self.new, self.api, SUBJECT, self.choice

    def local(self, account, op, **args):
        self.ops.append(args.get("action", op))
        if op == "login":
            self.assertEqual(args, dict(self.owner, password=PASSWORD))
            account._cookie = "fixture-cookie"
            return True
        if op == "me":
            return dict(self.current_owner, authenticated=True, role="operator", agendaAvailable=True)
        if op == "logout":
            return True
        self.assertEqual(op, "agenda")
        self.assertEqual(args, dict(expected=self.owner, action="sync-status", service=self.cfg["service"],
                                    source=self.bound["source"]))
        return dict(self.receipt)

    def invoke(self, *answers, error=False, redirected=None):
        out, err = StringIO(), StringIO()
        out.isatty = lambda: redirected != "stdout"
        err.isatty = lambda: redirected != "stderr"
        with (Store(self.path) as store, redirect_stdout(out), redirect_stderr(err),
              patch("sys.stdin.isatty", return_value=redirected != "stdin"),
              patch("builtins.input", side_effect=answers) as prompt):
            if error:
                with self.assertRaises(Problem) as failure:
                    reconnect(store)
                print(failure.exception)
            else:
                self.assertEqual(reconnect(store), 0)
        output = out.getvalue() + err.getvalue()
        self.assertEqual(prompt.call_count, len(answers), output)
        for value in (*self.old.values(), *self.new.values(), OLD_PASSWORD, PASSWORD, "fixture-cookie",
                      self.receipt["version"], self.grant["consent"], self.bound["binding"]):
            self.assertNotIn(value, output)
        return output

    def test_exact_provider_and_backend_only_replace_credentials_and_keep_worker_off(self):
        for service, backend in (("drive", "files"), ("github", "keychain"), ("calendar", "files")):
            with self.subTest(service=service):
                if service != "drive":
                    self.prepare(service, backend)
                before = {p.name: p.read_bytes() for p in self.path.glob("*.json")}
                text = self.invoke("RECONNECT", "SAVE " + backend.upper())
                for value in (SUBJECT, self.choice.identifier, self.choice.label, "studio/tester", "17341",
                              "READ", "ENABLE", "sync enable", "sync once", "sync run"):
                    self.assertIn(value, text)
                self.select.assert_called_once_with(service, existing=(self.cfg["identifier"], self.bound))
                self.assertEqual(self.ops, ["login", "me", "sync-status", "logout"])
                self.assertEqual(len(self.api.mock_calls), 1)
                self.replace.assert_called_once()
                store = self.replace.call_args.args[0]
                expected = dict(binding=self.bound["binding"], provider=self.old, ratchet=dict(password=OLD_PASSWORD))
                self.replace.assert_called_once_with(store, self.cfg, self.bound, self.new, PASSWORD, expected=expected)
                after = {p.name: p.read_bytes() for p in self.path.glob("*.json")}
                if backend == "files":
                    self.assertNotEqual(before.pop("secrets.json"), after.pop("secrets.json"))
                self.assertEqual(before, after)
                with Store(self.path) as reopened:
                    self.assertEqual(connect_store.credential(reopened, self.cfg, "provider"), self.new)
                    self.assertEqual(connect_store.credential(reopened, self.cfg, "ratchet"), dict(password=PASSWORD))
                self.select.reset_mock()
                self.replace.reset_mock()
                self.ops.clear()

    def test_cli_reconnect_only_offers_the_bound_source_and_never_approves_sync(self):
        self.select.side_effect = SELECT
        self.receipt.update(healthRevision=str(uuid4()), health=dict(status="blocked", seen=1800000010000, next=0),
                            paired=False)
        out, err = StringIO(), StringIO()
        out.isatty = err.isatty = lambda: True
        with (patch.object(connect, "Picker") as picker, patch.object(connect, "google",
              return_value=(self.new, self.api, SUBJECT)), redirect_stdout(out), redirect_stderr(err),
              patch("sys.stdin.isatty", return_value=True),
              patch("builtins.input", side_effect=["RECONNECT", "SAVE FILES"])):
            chooser = picker.return_value.__enter__.return_value
            chooser.choose.return_value = 0
            self.assertEqual(sync.main(["reconnect", str(self.path)]), 0)
            chooser.choose.assert_called_once_with("drive", ["Plans · folder-id"])
            self.assertEqual(sync.main(["once", str(self.path)]), 1)
        self.assertEqual(self.ops, ["login", "me", "sync-status", "logout"])
        self.assertEqual([c.args[0] for c in self.api.get.call_args_list], ["/drive/v3/files/folder-id"] * 2)
        with Store(self.path) as store:
            self.assertEqual(store.read("grant.json"), self.grant)
            self.assertEqual(connect_store.credential(store, self.cfg, "provider"), self.new)
        for hidden in (*self.old.values(), *self.new.values(), OLD_PASSWORD, PASSWORD, self.grant["consent"]):
            self.assertNotIn(hidden, out.getvalue() + err.getvalue())

    def test_expired_drive_recovers_only_after_separate_interactive_approval(self):
        seen = self.receipt["checked"] + 600000
        self.receipt.update(enabled=True, paired=True, health=None, healthRevision=str(uuid4()))
        with Store(self.path) as store:
            store.write("grant.json", dict(self.grant, running=True))
            store.delete("state.json")
        writes = []
        scans = []

        def local(account, op, **args):
            if op == "login":
                self.assertEqual(args["password"], PASSWORD if self.select.called else OLD_PASSWORD)
                account._cookie = "fixture-cookie"
                return True
            if op != "agenda" or args["action"] == "sync-status":
                return self.local(account, op, **args)
            self.assertEqual(args["expected"], self.owner)
            self.assertEqual(args["source"], self.bound["source"])
            self.assertEqual(args["version"], self.receipt["version"])
            action = args["action"]
            writes.append(action)
            if action != "sync-enable":
                self.assertEqual(args["consent"], self.receipt["consent"])
            if action == "sync-health":
                self.assertEqual(args["healthRevision"], self.receipt["healthRevision"])
                self.assertEqual((args["status"], args["delay"]), ("blocked", 0))
                self.receipt.update(enabled=False, health=dict(status="blocked", seen=seen, next=0))
            elif action == "sync-enable":
                self.receipt.update(enabled=True, consent=str(uuid4()), health=None)
            else:
                self.assertEqual(action, "sync-apply")
                self.assertEqual(args["interval"], self.cfg["interval"])
                self.assertEqual(args["events"], [])
                self.receipt.update(count=0, checked=seen, health=dict(
                    status="ok", seen=seen, next=seen + args["interval"] * 1000))
            self.receipt.update(version=str(uuid4()), healthRevision=str(uuid4()))
            return dict(self.receipt)

        def authorize(service, credentials, gate, *, connected):
            self.assertEqual((service, connected), ("drive", True))
            if credentials == self.old:
                raise Revoked("https://example.invalid/synthetic-failure")
            self.assertEqual(credentials, self.new)
            return self.api, SUBJECT

        def get(path, **params):
            if self.api.before_read:
                self.api.before_read()
            if path == "/drive/v3/files":
                scans.append(params["q"])
                return dict(incompleteSearch=False, files=[])
            self.assertEqual(path, "/drive/v3/files/folder-id")
            return dict(self.api.get.return_value, version="1")

        def command(action, *answers, code=0):
            out, err = StringIO(), StringIO()
            out.isatty = err.isatty = lambda: True
            with (redirect_stdout(out), redirect_stderr(err), patch("sys.stdin.isatty", return_value=True),
                  patch("builtins.input", side_effect=answers)):
                self.assertEqual(sync.main([action, str(self.path)]), code)
            for hidden in (*self.old.values(), *self.new.values(), OLD_PASSWORD, PASSWORD,
                           self.receipt["consent"], "synthetic-failure"):
                self.assertNotIn(hidden, out.getvalue() + err.getvalue())
            if action == "status":
                return json.loads(out.getvalue())

        self.post.side_effect = local
        self.api.before_read = None
        self.api.get.side_effect = get
        with patch("runtime.personal.sync_poll.authorize", side_effect=authorize):
            command("once", code=1)
            blocked = command("status")
            self.assertEqual((blocked["worker"], blocked["stored"], blocked["checked"]), ("blocked", 3, 1800000000000))
            command("reconnect", "RECONNECT", "SAVE FILES")
            command("once", code=1)
            command("enable", "READ", "")
            self.assertEqual(command("status")["worker"], "blocked")
            self.assertEqual(writes, ["sync-health"])
            self.assertFalse(scans)
            command("enable", "READ", "ENABLE")
            self.assertNotEqual(self.grant["consent"], self.receipt["consent"])
            self.assertEqual(command("status")["worker"], "unknown")
            self.assertFalse(scans)
            command("once")
            self.assertEqual(command("status")["health"]["status"], "ok")
            self.assertEqual(writes, ["sync-health", "sync-enable", "sync-apply"])
            self.assertEqual(len(scans), 2)

    def test_wrong_oauth_identity_cannot_list_or_load_provider_collections(self):
        self.select.side_effect = SELECT
        with patch.object(connect, "Picker") as picker, patch.object(connect, "google",
                return_value=(self.new, self.api, "wrong-subject")):
            self.invoke("RECONNECT", error=True)
            picker.return_value.__enter__.return_value.choose.assert_not_called()
        self.api.get.assert_not_called()
        self.replace.assert_not_called()

    def test_blocked_worker_receipt_does_not_authorize_or_start_a_scan(self):
        self.receipt.update(healthRevision=str(uuid4()), health=dict(status="blocked", seen=1800000010000, next=0))
        text = self.invoke("RECONNECT", "SAVE FILES")
        self.assertIn("Local sync is off", text)
        self.assertEqual(self.ops, ["login", "me", "sync-status", "logout"])
        self.assertNotIn(self.receipt["healthRevision"], text)
        self.replace.assert_called_once()
        with Store(self.path) as store:
            self.assertEqual(store.read("grant.json"), self.grant)
            self.assertEqual(store.read("state.json")["result"], "suspended")

    def test_wrong_ratchet_account_or_unavailable_server_refuses_replacement(self):
        self.current_owner = dict(self.owner, tenant="elsewhere")
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.assertEqual(self.ops, ["login", "me", "logout"])
        self.post.side_effect = Problem("No response.")
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.replace.assert_not_called()

    def test_refused_keychain_access_never_falls_back_to_files(self):
        self.prepare("calendar", "keychain")
        self.keychain.read.side_effect = Problem("Keychain unavailable.")
        self.invoke("RECONNECT", error=True)
        self.assertFalse((self.path / "secrets.json").exists())
        self.select.assert_not_called()
        self.replace.assert_not_called()

    def test_never_enabled_requires_no_server_consent(self):
        with Store(self.path) as store:
            store.delete("grant.json")
            store.delete("state.json")
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.replace.assert_not_called()
        self.receipt.update(consent=None, count=0, checked=None)
        self.invoke("RECONNECT", "SAVE FILES")
        self.replace.assert_called_once()
        self.assertFalse((self.path / "grant.json").exists())

    def test_private_terminal_and_both_free_leases_required(self):
        for stream in ("stdin", "stdout", "stderr"):
            self.invoke(error=True, redirected=stream)
        for lease in ("worker.lock", "control.lock"):
            with Store(self.path) as store, store.lock(lease):
                self.invoke(error=True)
        self.select.assert_not_called()
        self.replace.assert_not_called()

    def test_manual_mismatched_and_running_grants_refused_before_browser(self):
        with Store(self.path) as store:
            for change in (dict(running=True), dict(binding="a" * 64), dict(source="b" * 64),
                           dict(config=dict(self.cfg, port=7734)), dict(consent=None)):
                store.write("grant.json", dict(self.grant, **change))
                self.invoke(error=True)
            store.delete("grant.json")
            store.delete("connection.json")
            self.invoke(error=True)
        self.select.assert_not_called()
        self.secret.assert_not_called()
        self.replace.assert_not_called()

    def test_cancel_and_backend_switch_do_not_prompt_for_ratchet_password(self):
        self.invoke("reconnect")
        self.select.assert_not_called()
        self.invoke("RECONNECT", "SAVE KEYCHAIN")
        self.prepare("calendar", "keychain")
        self.invoke("RECONNECT", "SAVE FILES")
        self.select.return_value = None
        self.invoke("RECONNECT")
        self.secret.assert_not_called()
        self.post.assert_not_called()
        self.replace.assert_not_called()

    def test_approval_uses_the_same_connection_shown_before_browser(self):
        def changed(service, **kwargs):
            with Store(self.path) as store:
                store.delete("connection.json")
            return self.select.return_value

        self.select.side_effect = changed
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.secret.assert_not_called()
        self.api.get.assert_not_called()
        self.post.assert_not_called()
        self.replace.assert_not_called()

    def test_other_account_service_or_folder_rejected_before_review(self):
        for subject, choice in (("other", self.choice), (SUBJECT, CHOICES["calendar"]),
                                (SUBJECT, Source("drive", "other-folder", self.choice.label))):
            self.select.return_value = NEW_PROVIDER, self.api, subject, choice
            self.invoke("RECONNECT", error=True)
        self.api.get.assert_not_called()
        self.secret.assert_not_called()
        self.replace.assert_not_called()

    def test_same_repository_name_with_replaced_node_or_changed_owner_refused(self):
        self.prepare("github")
        self.api.query.return_value["viewer"]["id"] = "other"
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.api.query.return_value["viewer"]["id"] = SUBJECT
        self.api.query.return_value["repository"]["id"] = "R_other"
        self.select.return_value = NEW_PROVIDER, self.api, SUBJECT, Source("github", "R_other", self.choice.label)
        self.invoke("RECONNECT", error=True)
        self.api.query.assert_called_once()
        self.replace.assert_not_called()

    def test_changed_identity_at_reverification_rejected(self):
        with patch.object(connect.connect_sources, "verify", return_value="other-folder") as verify:
            self.invoke("RECONNECT", "SAVE FILES", error=True)
        verify.assert_called_once_with(self.api, self.choice, expected_owner=SUBJECT)
        self.replace.assert_not_called()

    def test_missing_or_different_server_consent_refused(self):
        self.receipt.update(consent=str(uuid4()), enabled=True)
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.receipt.update(consent=None, enabled=False, count=0, checked=None)
        self.invoke("RECONNECT", "SAVE FILES", error=True)
        self.replace.assert_not_called()

    def test_local_changes_during_review_refuse_replacement(self):
        with Store(self.path) as store:
            bundle = store.read("secrets.json")
            for name, value in (("config.json", dict(self.cfg, interval=300)),
                                ("secrets.json", dict(bundle, provider=dict(token="other"))),
                                ("secrets.json", dict(bundle, ratchet=dict(password="other"))),
                                ("grant.json", dict(self.grant, running=True)),
                                ("connection.json", dict(self.bound, nonce="b" * 64))):
                with self.subTest(name=name):
                    original = store.read(name)
                    def change(*args, **kwargs):
                        store.write(name, value)
                        return self.api.get.return_value
                    self.api.get.side_effect = change
                    self.invoke("RECONNECT", "SAVE FILES", error=True)
                    self.assertEqual(store.read(name), value)
                    store.write(name, original)
        # Secret swaps are compared against the original bundle in the store.
        self.assertEqual(self.replace.call_count, 2)

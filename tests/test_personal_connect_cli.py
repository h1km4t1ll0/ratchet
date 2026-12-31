"""Offline onboarding through the CLI, browser callback boundary and restarted worker."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
import getpass
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4
import warnings

from runtime.personal import __main__ as personal, connect
from runtime.personal.client import Problem
from runtime.personal.sync_api import digest
from runtime.personal.sync_store import Store


OWNER = dict(tenant="studio", username="tester")
DESTINATION = ("studio", "tester", "17341", "7", "plans")
CLIENT = "fixture-client.apps.googleusercontent.com"
SECRET, CODE, REFRESH = "fixture-client-secret", "fixture-code", "fixture-refresh"
ACCESS, PASSWORD = "fixture-access-token", "fixture-local-password"
ACCOUNT, FOLDER = "fixture-subject", "folder-two"
SOURCE = digest("drive", ACCOUNT, FOLDER)
PICKER = "http://127.0.0.1:49153/choose/" + "p" * 43
PRIVATE = (CLIENT, SECRET, CODE, REFRESH, ACCESS, PASSWORD, PICKER, "Private file")


class ConnectCLI(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        self.directory = self.home / ".ratchet-sync-plans"
        stack.enter_context(patch.object(Path, "home", return_value=self.home))
        block = AssertionError("Unexpected external access")
        self.keychain = stack.enter_context(patch.object(connect.connect_keychain, "available", return_value=False))
        self.native = stack.enter_context(patch.object(connect.connect_keychain, "_item", side_effect=block))
        stack.enter_context(patch.object(connect.connect_loopback, "_open", side_effect=block))
        stack.enter_context(patch("socket.socket", side_effect=block))
        stack.enter_context(patch("ssl.SSLContext"))
        for protocol in ("HTTP", "HTTPS"):
            stack.enter_context(patch("http.client." + protocol + "Connection", side_effect=block))
        stack.enter_context(patch("runtime.personal.sync_auth._google", side_effect=self.google))
        stack.enter_context(patch("runtime.personal.client.Remote.get", side_effect=self.drive))
        stack.enter_context(patch("runtime.personal.client.Agenda._post", autospec=True, side_effect=self.ratchet))
        self.secret = stack.enter_context(patch("getpass.getpass", side_effect=[CLIENT, SECRET, PASSWORD]))
        self.browser = stack.enter_context(patch.object(connect.connect_loopback, "ask", side_effect=self.callback))
        picker = stack.enter_context(patch.object(connect, "Picker"))
        self.picker = picker.return_value.__enter__.return_value
        self.picker.url = PICKER
        self.picker.choose.return_value = 1
        self.folder = dict(id=FOLDER, name="Plans", version="7", mimeType="application/vnd.google-apps.folder",
                           trashed=False, capabilities=dict(canListChildren=True))
        self.selected = dict(self.folder)
        self.subject, self.owner = ACCOUNT, OWNER
        self.receipt = dict(service="drive", source=SOURCE, enabled=False, consent=None, count=0,
                            version=str(uuid4()), checked=None)
        self.local, self.remote, self.applied = [], [], []

    def callback(self, build_url, *, provider, picker_url):
        self.assertEqual((provider, picker_url), ("google", PICKER))
        url = build_url("http://127.0.0.1:49152/", "fixture-state")
        self.assertEqual(urlsplit(url).netloc, "accounts.google.com")
        self.assertNotIn(SECRET, url)
        self.scopes = parse_qs(urlsplit(url).query)["scope"][0].split()
        self.assertIn("https://www.googleapis.com/auth/drive.metadata.readonly", self.scopes)
        self.assertIn("openid", self.scopes)
        return CODE, "http://127.0.0.1:49152/"

    def google(self, host, method, path, headers, body=None):
        if host == "openidconnect.googleapis.com":
            self.assertEqual((method, path, headers["Authorization"]), ("GET", "/v1/userinfo", "Bearer " + ACCESS))
            return dict(sub=self.subject, email="synthetic@example.invalid", email_verified=True)
        self.assertEqual((host, method, path), ("oauth2.googleapis.com", "POST", "/token"))
        form = parse_qs(body.decode())
        self.assertEqual((form["client_id"], form["client_secret"]), ([CLIENT], [SECRET]))
        grant = form["grant_type"][0]
        self.remote.append(grant)
        token = dict(access_token=ACCESS, token_type="Bearer", expires_in=3600,
                     scope=" ".join(self.scopes))
        if grant == "authorization_code":
            self.assertEqual(form["code"], [CODE])
            token.update(refresh_token=REFRESH)
        else:
            self.assertEqual((grant, form["refresh_token"]), ("refresh_token", [REFRESH]))
        return token

    def drive(self, path, **params):
        if path == "/drive/v3/files/" + FOLDER:
            self.remote.append("verify")
            return self.selected
        self.assertEqual(path, "/drive/v3/files")
        if "in parents" in params["q"]:
            self.assertIn("'" + FOLDER + "' in parents", params["q"])
            self.remote.append("contents")
            files = [dict(id="doc", name="Private file", modifiedTime="2026-01-01T00:00:00Z",
                          mimeType="text/plain", parents=[FOLDER], trashed=False)]
        else:
            self.remote.append("folders")
            files = [dict(self.folder, id="folder-one", name="Other"), self.folder]
        return dict(incompleteSearch=False, files=files)

    def ratchet(self, account, op, **body):
        action = body.get("action", op)
        self.local.append(action)
        if op == "login":
            self.assertEqual(body, dict(OWNER, password=PASSWORD))
            account._cookie = "fixture-cookie"
            return True
        self.assertEqual(account._cookie, "fixture-cookie")
        if op == "me":
            return dict(self.owner, authenticated=True, role="operator", agendaAvailable=True)
        if op == "logout":
            return True
        self.assertEqual((body["expected"], body["service"], body["source"]),
                         (OWNER, self.receipt["service"], self.receipt["source"]))
        if action == "sync-status":
            return dict(self.receipt)
        if action in ("sync-enable", "sync-apply"):
            self.assertEqual(body["version"], self.receipt["version"])
        if action == "sync-enable":
            self.receipt.update(consent=str(uuid4()), enabled=True)
        else:
            self.assertTrue(self.receipt["enabled"])
            self.assertEqual(body["consent"], self.receipt["consent"])
            if action == "sync-stop":
                self.receipt.update(enabled=False)
            else:
                self.assertEqual(action, "sync-apply")
                self.assertEqual(len(body["events"]), 1)
                self.applied.append(body["events"])
                self.receipt.update(count=1, checked=1800000000000)
        self.receipt.update(version=str(uuid4()))
        return dict(self.receipt)

    def invoke(self, args, *answers, status=0, redirected=None):
        out, err = StringIO(), StringIO()
        out.isatty = lambda: redirected != "stdout"
        err.isatty = lambda: redirected != "stderr"
        with (redirect_stdout(out), redirect_stderr(err), patch("sys.argv", ["personal", "sync", *args]),
              patch("sys.stdin.isatty", return_value=redirected != "stdin"),
              patch("builtins.input", side_effect=answers) as prompt):
            result = personal.main()
        output = out.getvalue() + err.getvalue()
        self.assertNotIn("Sync failed.", output)  # Do not mistake a caught assertion for a refusal.
        self.assertEqual(result, status, output)
        self.assertEqual(prompt.call_count, len(answers), output)
        self.native.assert_not_called()
        for value in (*PRIVATE, "fixture-cookie", self.receipt["version"], self.receipt["consent"]):
            if value:
                self.assertNotIn(value, output)
        return output

    def sign_in(self, *answers, status=0):
        return self.invoke(["connect", "drive"], *DESTINATION, "CONNECT", *answers, status=status)

    def test_refuse_redirected_streams_before_prompting(self):
        for stream in ("stdin", "stdout", "stderr"):
            with self.subTest(stream=stream):
                output = self.invoke(["connect"], status=1, redirected=stream)
                self.assertIn("terminal", output)
        self.secret.assert_not_called()
        self.browser.assert_not_called()

    def test_bad_arguments_are_never_echoed(self):
        for args in ([SECRET], ["drive", "--client-secret", SECRET]):
            out, err = StringIO(), StringIO()
            with (redirect_stdout(out), redirect_stderr(err), self.assertRaises(SystemExit) as result,
                  patch("sys.argv", ["personal", "sync", "connect", *args])):
                personal.main()
            self.assertEqual(result.exception.code, 2)
            self.assertNotIn(SECRET, out.getvalue() + err.getvalue())
        self.secret.assert_not_called()
        self.browser.assert_not_called()

    def test_existing_destination_rejects_reconnect_before_browser(self):
        self.directory.mkdir(mode=0o700)
        marker = self.directory / "fixture"
        marker.write_text("original")
        self.invoke(["connect", "drive"], *DESTINATION, status=1)
        self.assertEqual(marker.read_text(), "original")
        self.assertEqual(list(self.directory.iterdir()), [marker])
        self.secret.assert_not_called()
        self.browser.assert_not_called()

    def test_explicit_browser_opt_in_for_each_service_and_prompted_choice(self):
        for service in ("calendar", "drive", "github"):
            self.invoke(["connect", service], *DESTINATION, "connect")
        self.invoke(["connect"], "drive", *DESTINATION, "")
        self.secret.assert_not_called()
        self.browser.assert_not_called()
        self.assertFalse(list(self.home.iterdir()))

    def test_hidden_input_failure_stops_before_browser(self):
        def warn(prompt):
            warnings.warn(SECRET, getpass.GetPassWarning)
            return SECRET

        self.secret.side_effect = warn
        self.assertIn("hidden input", self.sign_in(status=1))
        self.secret.assert_called_once()
        self.browser.assert_not_called()

    def test_browser_denial_and_picker_cancel_never_prompt_for_local_password(self):
        self.browser.side_effect = Problem("Browser sign-in cancelled or denied.")
        self.sign_in(status=1)
        self.assertEqual(self.remote, [])
        self.picker.choose.assert_not_called()
        self.secret.side_effect = [CLIENT, SECRET]
        self.browser.side_effect = self.callback
        self.picker.choose.return_value = None
        self.sign_in()
        self.assertEqual(self.secret.call_count, 4)
        self.assertEqual(self.local, [])
        self.assertFalse(list(self.home.iterdir()))

    def test_storage_consent_must_match_displayed_backend(self):
        for keychain, wrong in ((False, "SAVE KEYCHAIN"), (True, "SAVE FILES")):
            self.keychain.return_value = keychain
            self.secret.side_effect = [CLIENT, SECRET]
            self.sign_in(wrong)
        self.assertEqual(self.secret.call_count, 4)
        self.assertEqual(self.local, [])
        self.assertNotIn("verify", self.remote)
        self.assertFalse(list(self.home.iterdir()))

    def test_source_change_after_review_aborts_publication(self):
        self.selected.update(name="Changed")
        self.assertIn("changed", self.sign_in("SAVE FILES", status=1))
        self.assertEqual(self.local, ["login", "me", "logout"])
        self.assertFalse(list(self.home.iterdir()))

    def test_wrong_ratchet_tenant_aborts_publication_and_logs_out(self):
        self.owner = dict(OWNER, tenant="elsewhere")
        self.sign_in("SAVE FILES", status=1)
        self.assertEqual(self.local, ["login", "me", "logout"])
        self.assertNotIn("verify", self.remote)
        self.assertFalse(list(self.home.iterdir()))

    def test_saved_account_cannot_be_substituted_at_later_enable(self):
        self.sign_in("SAVE FILES", "")
        self.assertEqual(self.local, ["login", "me", "logout"])
        self.subject = "replacement"
        self.remote.clear()
        self.invoke(["enable", str(self.directory)], "READ", status=1)
        self.assertEqual(self.remote, ["refresh_token"])
        self.assertNotIn("sync-enable", self.local)
        self.assertFalse((self.directory / "grant.json").exists())

    def test_read_without_enable_saves_only_connection(self):
        self.sign_in("SAVE FILES", "READ", "")
        self.assertIn("sync-status", self.local)
        self.assertNotIn("sync-enable", self.local)
        self.assertTrue((self.directory / "connection.json").exists())
        self.invoke(["once", str(self.directory)], status=1)
        self.assertNotIn("contents", self.remote)
        self.assertEqual(self.applied, [])

    def test_github_browser_connection_checks_public_owner_during_poll(self):
        token = "gho_synthetic_public_only"
        self.secret.side_effect = ["fixture-OAuth-App", SECRET, PASSWORD]
        self.picker.choose.return_value = 0
        self.receipt.update(service="github", source=digest("github", ACCOUNT, "R_example"))
        repo = dict(id="R_example", nameWithOwner="Name/App", hasIssuesEnabled=True,
                    isPrivate=False, owner=dict(id=ACCOUNT))
        viewer = dict(id=ACCOUNT)
        result = dict(id="issue", number=4, title="Example", state="OPEN", updatedAt="2026-03-01T12:00:00Z")
        issues = dict(nodes=[result], totalCount=1, pageInfo=dict(hasNextPage=False, endCursor="last"))

        def callback(build_url, *, provider, picker_url):
            self.assertEqual((provider, picker_url), ("github", PICKER))
            url = build_url("http://127.0.0.1:49152/", "fixture-state")
            self.assertEqual(urlsplit(url).netloc, "github.com")
            self.assertNotIn("scope", parse_qs(urlsplit(url).query))
            return CODE, "http://127.0.0.1:49152/"

        def reply(document, variables):
            if "PickRepository" in document:
                return dict(viewer=dict(viewer, repositories=dict(nodes=[repo])))
            if "repository(" in document:
                return dict(viewer=viewer, repository=repo)
            if "OpenIssues" in document:
                return dict(node=dict(repo, issues=issues))
            return dict(viewer=viewer)

        self.browser.side_effect = callback
        with (patch("runtime.personal.connect_github._exchange", return_value=token),
              patch("runtime.personal.client.Remote.query", side_effect=reply)):
            output = self.invoke(["connect", "github"], *DESTINATION, "CONNECT", "SAVE FILES", "READ", "ENABLE")
            self.assertNotIn(token, output)
            self.picker.choose.assert_called_once_with("github", ["Name/App"])
            self.invoke(["once", str(self.directory)])
            self.assertEqual(self.applied[0][0]["title"], "GitHub #4 · Example")
            repo.update(isPrivate=True)
            self.invoke(["once", str(self.directory)], status=1)
            self.assertFalse(self.receipt["enabled"])
            self.assertEqual(len(self.applied), 1)

    def test_calendar_browser_connection_uses_keychain_and_imports_only_after_enable(self):
        identifier = "home@example.invalid"
        self.receipt.update(service="calendar", source=digest("calendar", ACCOUNT, identifier))
        self.keychain.return_value = True
        self.picker.choose.return_value = 0
        self.browser.side_effect = lambda build_url, **kw: self.calendar_callback(build_url)
        items = {}
        selected = dict(id=identifier, summary="Personal", accessRole="owner", timeZone="UTC")
        now = datetime.now(timezone.utc).replace(microsecond=0)
        event = dict(id="sample", summary="Demo calendar appointment", status="confirmed",
                     start=dict(dateTime=(now + timedelta(hours=1)).isoformat()),
                     end=dict(dateTime=(now + timedelta(hours=2)).isoformat()))

        def calendar(path, **params):
            if path.endswith("/calendarList"):
                return dict(items=[selected])
            if path.endswith("/events"):
                return dict(items=[event], nextSyncToken="done", timeZone="UTC", accessRole="owner",
                            updated="2026-03-01T10:00:00Z")
            return selected

        with (patch("runtime.personal.client.Remote.get", side_effect=calendar),
              patch.object(connect.connect_keychain, "put", side_effect=items.__setitem__),
              patch.object(connect.connect_keychain, "read", side_effect=items.__getitem__)):
            self.invoke(["connect", "calendar"], *DESTINATION, "CONNECT", "SAVE KEYCHAIN", "READ", "ENABLE")
            self.assertFalse(self.applied)
            self.assertEqual(len(items), 1)
            self.assertFalse((self.directory / "secrets.json").exists())
            self.invoke(["once", str(self.directory)])
            self.assertEqual(self.applied[0][0]["title"], event["summary"])
        for path in self.directory.iterdir():
            for value in PRIVATE:
                self.assertNotIn(value, path.read_text())

    def calendar_callback(self, build_url):
        url = build_url("http://127.0.0.1:49152/", "fixture-state")
        self.scopes = parse_qs(urlsplit(url).query)["scope"][0].split()
        self.assertIn("https://www.googleapis.com/auth/calendar.events.owned.readonly", self.scopes)
        return CODE, "http://127.0.0.1:49152/"

    def test_selected_folder_survives_restart_and_changed_account_suspends(self):
        output = self.invoke(["connect"], "drive", *DESTINATION, "CONNECT", "SAVE FILES", "READ", "ENABLE")
        self.picker.choose.assert_called_once_with("drive", ["Other · folder-one", "Plans · folder-two"])
        for review in (ACCOUNT, FOLDER, "Plans", "studio/tester", "PLAINTEXT", "7 minutes"):
            self.assertIn(review, output)
        self.assertNotIn("contents", self.remote)
        with Store(self.directory) as store:
            binding = store.read("connection.json")
            grant = store.read("grant.json")
            self.assertEqual(grant["config"], dict(OWNER, service="drive", port=17341, identifier=FOLDER, interval=420))
            for record in (binding, grant):
                self.assertEqual((record["account"], record["source"]), (digest("drive", ACCOUNT), SOURCE))
                for value in PRIVATE:
                    self.assertNotIn(value, json.dumps(record))
            self.assertTrue(grant["running"])
            self.assertEqual(grant["consent"], self.receipt["consent"])
        self.remote.clear()
        once = ["once", str(self.directory)]
        output = self.invoke(once, redirected="stdin")
        self.assertNotIn(ACCOUNT, output)
        self.assertNotIn(FOLDER, output)
        self.assertEqual(self.remote.count("refresh_token"), 1)
        self.assertEqual(self.remote.count("contents"), 2)
        self.assertEqual(self.applied, [[dict(id=digest(SOURCE, "doc")[:32], title="Drive · Private file",
                                            start=1767225600000)]])
        self.remote.clear()
        self.subject = "replacement"
        self.invoke(once, redirected="stdin", status=1)
        self.assertEqual(self.remote, ["refresh_token"])
        self.assertIn("sync-stop", self.local)
        self.assertFalse(self.receipt["enabled"])
        self.assertEqual(len(self.applied), 1)
        self.browser.assert_called_once()
        self.assertEqual(self.secret.call_count, 3)

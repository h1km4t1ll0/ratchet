"""Offline CLI lifecycle through a real private store and two synthetic HTTP peers."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import uuid4

from runtime.personal import sync
from runtime.personal.sync_api import digest
from runtime.personal.sync_store import Store


OWNER = dict(tenant="studio", username="tester")
CONFIG = dict(OWNER, port=17341, service="github", identifier="fixture/project")
TOKEN = "fixture-provider-token"
PASSWORD = "fixture-local-password"
SESSION = "ratchet_session=" + "a" * 64
ACCOUNT, REPO = "U_fixture_person", "R_fixture_project"
SOURCE = digest("github", ACCOUNT, REPO)
ISSUE = dict(id="I_fixture_issue", number=42, title="Private fixture title",
             updatedAt="2026-01-01T00:00:00Z", state="OPEN")


class SyncCLI(TestCase):
    def setUp(self):
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        temporary = TemporaryDirectory(dir=build)
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)
        with Store(self.directory) as store:
            store.write("config.json", CONFIG)
            store.write("provider.json", {"token": TOKEN})
            store.write("ratchet.json", {"password": PASSWORD})
        self.receipt = dict(service="github", source=SOURCE, consent=None, enabled=False,
                            version=str(uuid4()), count=0, checked=None)
        self.account, self.repo = ACCOUNT, REPO
        self.rows = [ISSUE]
        self.calls, self.writes = [], []
        self.lose_reply = None
        for protocol, handler in (("HTTP", self.ratchet), ("HTTPS", self.github)):
            connection = patch("http.client." + protocol + "Connection",
                               side_effect=self.peer(handler))
            connection.start()
            self.addCleanup(connection.stop)

    def peer(self, handler):
        def connect(host, port=None, **options):
            connection = Mock()

            def request(method, path, *, headers, body):
                data, cookie = handler(host, port, method, path, headers, json.loads(body))
                response = Mock(status=200)
                response.read.return_value = json.dumps({"data": data}).encode()
                response.getheader.return_value = cookie
                connection.getresponse.return_value = response

            connection.request.side_effect = request
            return connection
        return connect

    def github(self, host, port, method, path, headers, body):
        self.assertEqual((host, port, method, path), ("api.github.com", None, "POST", "/graphql"))
        self.assertEqual(headers["Authorization"], "Bearer " + TOKEN)
        self.assertNotIn("Cookie", headers)
        self.assertNotIn(PASSWORD, json.dumps(body))
        query, variables = body["query"], body["variables"]
        repo = dict(id=self.repo, nameWithOwner=CONFIG["identifier"], hasIssuesEnabled=True)
        if "viewer" in query:
            self.calls.append("viewer")
            return {"viewer": {"id": self.account}}, ""
        if "repository(" in query:
            self.calls.append("repository")
            self.assertEqual(variables, {"owner": "fixture", "name": "project"})
            self.assertNotIn("issues(", query)
            return {"repository": repo}, ""
        self.calls.append("issues")
        self.assertIn("issues(", query)
        self.assertEqual(variables["id"], REPO)
        page = dict(hasNextPage=False, endCursor="cursor" if self.rows else None)
        issues = dict(nodes=self.rows, totalCount=len(self.rows), pageInfo=page)
        return {"node": dict(repo, issues=issues)}, ""

    def ratchet(self, host, port, method, path, headers, body):
        self.assertEqual((host, port, method, path), ("127.0.0.1", CONFIG["port"], "POST", "/api"))
        self.assertNotIn("Authorization", headers)
        self.assertNotIn(TOKEN, json.dumps(body))
        op = body["op"]
        self.calls.append(body.get("action", op))
        if op == "login":
            self.assertNotIn("Cookie", headers)
            self.assertEqual(body, dict(OWNER, op="login", password=PASSWORD))
            return True, SESSION + "; HttpOnly"
        self.assertEqual(headers["Cookie"], SESSION)
        if op == "me":
            return dict(OWNER, role="operator", authenticated=True, agendaAvailable=True), ""
        if op == "logout":
            return True, ""
        self.assertEqual(op, "agenda")
        action = body["action"]
        self.assertEqual(body["expected"], OWNER)
        self.assertEqual((body["service"], body["source"]), (self.receipt["service"], self.receipt["source"]))
        if action == "sync-status":
            return self.receipt, ""
        if action in ("sync-enable", "sync-apply"):
            self.assertEqual(body["version"], self.receipt["version"])
        if action == "sync-enable":
            self.receipt.update(consent=str(uuid4()), enabled=True)
        else:
            self.assertIsNotNone(self.receipt["consent"])
            self.assertEqual(body["consent"], self.receipt["consent"])
            if action == "sync-apply":
                self.assertTrue(self.receipt["enabled"])
                self.writes.append(body["events"])
                self.receipt.update(count=len(body["events"]), checked=1800000000000)
            elif action == "sync-stop":
                self.receipt.update(enabled=False)
            elif action == "sync-remove":
                self.receipt.update(enabled=False, consent=None, count=0, checked=None)
            else:
                self.fail("Unexpected agenda write: " + action)
        self.receipt.update(version=str(uuid4()))
        if self.lose_reply == action:
            raise TimeoutError(PASSWORD)
        return self.receipt, ""

    def invoke(self, action, *answers, tty=False, success=True):
        self.calls.clear()
        out, err = StringIO(), StringIO()
        replies = iter(answers)

        def reply(prompt):
            out.write(prompt)
            choice = next(replies)
            return choice() if callable(choice) else choice

        with (redirect_stdout(out), redirect_stderr(err), patch("sys.stdin.isatty", return_value=tty),
              patch.object(out, "isatty", return_value=tty), patch("builtins.input", reply)):
            result = sync.main([action, str(self.directory)])
        output = out.getvalue() + err.getvalue()
        self.assertIs(type(result), int)
        self.assertEqual(result, 0 if success else 1, output)
        self.assertNotIn("Sync failed.", output)  # Do not let a caught assertion pass as expected refusal.
        for key in ("version", "consent"):
            if self.receipt[key]:
                self.assertNotIn(self.receipt[key], output)
        for private in (PASSWORD, TOKEN, SESSION, ISSUE["title"], ISSUE["id"], "Amended private title"):
            self.assertNotIn(private, output)
        if action != "enable":
            for private in (ACCOUNT, REPO, SOURCE, CONFIG["identifier"]):
                self.assertNotIn(private, output)
        if "login" in self.calls:
            self.assertEqual(self.calls[-1], "logout")
        return output

    def enable(self):
        self.invoke("enable", "READ", "ENABLE", tty=True)
        self.assertTrue(self.receipt["enabled"])
        self.assertEqual(self.calls, ["viewer", "repository", "login", "me", "sync-status", "sync-enable", "logout"])
        with Store(self.directory) as store:
            grant = store.read("grant.json")
        self.assertTrue(grant["running"])
        self.assertEqual(grant["consent"], self.receipt["consent"])
        self.assertEqual(grant["source"], SOURCE)
        for private in (PASSWORD, TOKEN, SESSION, ACCOUNT, REPO):
            self.assertNotIn(private, json.dumps(grant))

    def test_requires_an_interactive_terminal_and_explicit_read(self):
        self.invoke("enable", success=False)
        self.assertEqual(self.calls, [])
        self.invoke("enable", "", tty=True)
        self.assertEqual(self.calls, [])
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])

    def test_invalid_cli_usage_never_echoes_arbitrary_arguments(self):
        output = StringIO()
        with redirect_stderr(output), self.assertRaises(SystemExit):
            sync.main(["run", str(self.directory), "--token", TOKEN])
        self.assertNotIn(TOKEN, output.getvalue())
        self.assertEqual(self.calls, [])

    def test_read_only_consent_never_persists_or_imports(self):
        self.invoke("enable", "READ", "", tty=True)
        self.assertEqual(self.calls, ["viewer", "repository", "login", "me", "sync-status", "logout"])
        self.assertFalse((self.directory / "grant.json").exists())
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])

    def test_replaced_credentials_during_confirmation_cannot_publish_grant(self):
        def replace_before_enable():
            with Store(self.directory) as store:
                store.write("provider.json", {"token": "fixture-replacement-token"})
            return "ENABLE"

        output = self.invoke("enable", "READ", replace_before_enable, tty=True, success=False)
        self.assertIn("changed during approval", output)
        self.assertNotIn("fixture-replacement-token", output)
        self.assertNotIn("sync-enable", self.calls)
        self.assertEqual(self.calls[-1], "logout")
        self.assertFalse((self.directory / "grant.json").exists())

    def test_launch_agent_only_restarts_an_authorized_worker(self):
        import plistlib
        import sys
        self.invoke("launchd", success=False)
        self.enable()
        job = plistlib.loads(self.invoke("launchd").encode())
        self.assertEqual(self.calls, [])
        self.assertEqual(job["KeepAlive"], {"SuccessfulExit": False})
        self.assertEqual(job["ProgramArguments"][:3], [sys.executable, "-I", "-B"])
        self.assertEqual(job["ProgramArguments"][-3:], ["sync", "run", str(self.directory)])
        self.assertNotIn("enable", job["ProgramArguments"])
        self.assertIn("hint", json.loads(self.invoke("status")))
        self.invoke("stop")
        self.invoke("launchd", success=False)

    def test_restart_update_and_scoped_deletion(self):
        self.enable()
        self.invoke("once")
        # The legacy API still supports status. Require a fresh gate before
        # viewer identity, repository resolution and both collection passes.
        self.assertEqual(self.calls, ["login", "me", "sync-status", "sync-status", "viewer",
                                      "sync-status", "repository", "sync-status", "issues",
                                      "sync-status", "issues", "sync-apply", "logout"])
        item = dict(id=digest(SOURCE, ISSUE["id"])[:32], title="GitHub #42 · " + ISSUE["title"],
                    start=1767225600000)
        self.assertEqual(self.writes, [[item]])
        self.rows = [dict(ISSUE, title="Amended private title", updatedAt="2026-01-02T00:00:00Z")]
        self.invoke("once")
        self.assertEqual(self.writes[1], [dict(item, title="GitHub #42 · Amended private title", start=1767312000000)])
        self.rows = []
        self.invoke("once")
        self.assertEqual(self.calls.count("issues"), 2)
        self.assertEqual(self.writes[2], [])
        self.assertEqual(self.receipt["count"], 0)

    def test_monitor_stop_and_remove_even_without_provider_credentials(self):
        self.enable()
        self.invoke("once")
        with Store(self.directory) as store:
            store.delete("provider.json")
        report = json.loads(self.invoke("status"))
        self.assertEqual((report["local"], report["server"], report["result"]), ("enabled", "enabled", "ok"))
        self.assertTrue(report["matches"])
        self.assertEqual(report["stored"], 1)
        self.assertEqual(self.calls, ["login", "me", "sync-status", "logout"])
        self.invoke("stop")
        self.assertEqual(self.calls, ["login", "me", "sync-status", "sync-stop", "logout"])
        self.assertFalse(self.receipt["enabled"])
        self.assertEqual(self.receipt["count"], 1)
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])
        self.invoke("remove")
        self.assertEqual(self.calls, ["login", "me", "sync-status", "sync-remove", "logout"])
        self.assertIsNone(self.receipt["consent"])
        self.assertEqual(self.receipt["count"], 0)
        self.assertFalse((self.directory / "grant.json").exists())

    def test_same_repository_name_rebound_to_another_id_suspends_without_import(self):
        self.enable()
        self.repo = "R_another_project"
        self.invoke("once", success=False)
        self.assertNotIn("issues", self.calls)
        self.assertIn("sync-stop", self.calls)
        self.assertEqual(self.writes, [])
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])

    def test_account_swap_stops_before_disclosing_the_repository(self):
        self.enable()
        self.account = "U_unapproved"
        self.invoke("once", success=False)
        self.assertIn("sync-stop", self.calls)
        self.assertNotIn("repository", self.calls)
        self.assertNotIn("issues", self.calls)
        self.assertEqual(self.writes, [])

    def test_old_directory_cannot_stop_or_delete_a_new_grant(self):
        self.enable()
        self.receipt.update(consent=str(uuid4()), version=str(uuid4()))
        self.assertFalse(json.loads(self.invoke("status"))["matches"])
        for action in ("stop", "remove"):
            self.invoke(action, success=False)
            self.assertEqual(self.calls, ["login", "me", "sync-status", "logout"])
            self.assertTrue(self.receipt["enabled"])
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])

    def test_offline_stop_is_durable_and_can_be_retried(self):
        self.enable()
        with patch("http.client.HTTPConnection") as offline:
            offline.return_value.request.side_effect = ConnectionRefusedError(PASSWORD)
            self.invoke("stop", success=False)
            report = json.loads(self.invoke("status", success=False))
        self.assertEqual((report["local"], report["server"]), ("off", "unconfirmed"))
        self.assertTrue(self.receipt["enabled"])
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])
        self.invoke("stop")
        self.assertFalse(self.receipt["enabled"])

    def test_lost_enable_reply_never_activates_until_a_fresh_interactive_approval(self):
        self.lose_reply = "sync-enable"
        self.invoke("enable", "READ", "ENABLE", tty=True, success=False)
        self.assertEqual(self.calls.count("sync-enable"), 1)
        self.assertTrue(self.receipt["enabled"])
        previous = self.receipt["consent"]
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])
        self.lose_reply = None
        self.enable()
        self.assertNotEqual(self.receipt["consent"], previous)

    def test_lost_write_reply_is_not_replayed_on_restart(self):
        self.enable()
        self.lose_reply = "sync-apply"
        self.invoke("once", success=False)
        self.assertEqual(len(self.writes), 1)
        report = json.loads(self.invoke("status"))
        self.assertEqual((report["result"], report["stored"]), ("retry", 1))
        self.invoke("once", success=False)
        self.assertEqual(self.calls, [])

    def google(self, service, identifier, scope, metadata, one, empty):
        cfg = dict(CONFIG, service=service, identifier=identifier)
        credentials = dict(client_id="synthetic", client_secret="private-fixture", refresh_token="fixture-refresh")
        with Store(self.directory) as store:
            store.write("config.json", cfg)
            store.write("provider.json", credentials)
        self.receipt.update(service=service, source=digest(service, ACCOUNT, identifier))
        auth = [dict(access_token=TOKEN, token_type="Bearer", expires_in=3600, scope="openid " + scope),
                dict(sub=ACCOUNT)]
        def replies(page):
            return [metadata, page, metadata] if service == "drive" else [metadata, page]
        pages = [*auth, metadata, *auth, *replies(one), *replies(one), *auth, *replies(empty), *replies(empty)]
        hosts = []
        def connect(host, **kwargs):
            self.assertIn(host, ("openidconnect.googleapis.com", "oauth2.googleapis.com", "www.googleapis.com"))
            hosts.append(host)
            conn = Mock()
            response = Mock(status=200)
            response.read.return_value = json.dumps(pages.pop(0)).encode()
            response.getheader.return_value = ""
            conn.getresponse.return_value = response
            return conn
        with patch("http.client.HTTPSConnection", side_effect=connect):
            for action, answers in (("enable", ["READ", "ENABLE"]), ("once", []), ("once", [])):
                output = self.invoke(action, *answers, tty=bool(answers))
                for private in credentials.values():
                    self.assertNotIn(private, output)
        self.assertEqual(pages, [])
        self.assertEqual(hosts.count("oauth2.googleapis.com"), 3)
        self.assertEqual(hosts.count("openidconnect.googleapis.com"), 3)
        self.assertEqual(len(self.writes[0]), 1)
        self.assertEqual(self.writes[1], [])
        return self.writes[0][0]

    def test_google_calendar_authorize_refresh_update_and_deletion(self):
        identifier = "calendar@example.invalid"
        start = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(hours=1)
        end = start + timedelta(hours=1)
        metadata = dict(id=identifier, timeZone="UTC", accessRole="owner")
        empty = dict(timeZone="UTC", accessRole="owner", updated="2026-03-01T10:00:00Z",
                     items=[], nextSyncToken="complete")
        event = dict(id="entry", summary="Synthetic meeting", status="confirmed",
                     start=dict(dateTime=start.isoformat()), end=dict(dateTime=end.isoformat()))
        scope = ("https://www.googleapis.com/auth/calendar.events.owned.readonly "
                 "https://www.googleapis.com/auth/calendar.calendarlist.readonly")
        item = self.google("calendar", identifier, scope, metadata, dict(empty, items=[event]), empty)
        self.assertEqual(item["title"], "Synthetic meeting")
        self.assertEqual(item["start"], int(start.timestamp()) * 1000)
        self.assertEqual(item["end"], int(end.timestamp()) * 1000)

    def test_google_drive_authorize_refresh_update_and_deletion(self):
        metadata = dict(id="folder", mimeType="application/vnd.google-apps.folder", trashed=False,
                        version="1", capabilities=dict(canListChildren=True))
        empty = dict(incompleteSearch=False, files=[])
        file = dict(id="file", name="Synthetic report", mimeType="text/plain", parents=["folder"],
                    trashed=False, modifiedTime="2026-01-01T00:00:00Z")
        item = self.google("drive", "folder", "https://www.googleapis.com/auth/drive.metadata.readonly",
                           metadata, dict(empty, files=[file]), empty)
        self.assertEqual(item["title"], "Drive · Synthetic report")
        self.assertEqual(item["start"], 1767225600000)
        self.assertNotIn("end", item)

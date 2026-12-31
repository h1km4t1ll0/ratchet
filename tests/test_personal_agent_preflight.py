"""Install through the CLI with real grant checks and synthetic HTTP and login sessions."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.personal import sync, sync_agent_identity, sync_launchctl
from runtime.personal.sync_agent_files import AgentFile
from runtime.personal.sync_api import config, digest
from runtime.personal.sync_store import Store

if __package__:
    from .test_personal_agent_lifecycle import GRANT, NEW, SECRET, LoginSession, Terminal
else:
    from test_personal_agent_lifecycle import GRANT, NEW, SECRET, LoginSession, Terminal


OWNER = dict(tenant="studio", username="tester")
CFG = config(dict(OWNER, port=17341, service="drive", identifier="fixture-folder"))
SUBJECT = "fixture-user"
SOURCE = digest("drive", SUBJECT, CFG["identifier"])
SESSION = "ratchet_session=" + "a" * 64
TOKEN = "fixture-access-token"
GOOGLE = ["/token", "/v1/userinfo", "/drive/v3/files/fixture-folder"]


class AgentPreflight(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        stack.enter_context(patch.object(Path, "home", return_value=home))
        stack.enter_context(patch.object(sync_launchctl.sys, "platform", "darwin"))
        self.directory = home / "source"
        self.directory.mkdir(mode=0o700)
        self.plist = home / "Library" / "LaunchAgents" / (sync_agent_identity.label(self.directory) + ".plist")
        uid = os.getuid() or 617
        stack.enter_context(patch.object(sync_launchctl, "os", SimpleNamespace(getuid=lambda: uid, geteuid=lambda: uid)))
        self.login = LoginSession(self.plist, uid)
        self.login.at_bootstrap = lambda: self.events.append("bootstrap")
        stack.enter_context(patch.object(sync_launchctl.subprocess, "run", side_effect=self.login.run))
        for name in ("subprocess.Popen", "socket.socket"):
            guard = stack.enter_context(patch(name, side_effect=AssertionError("External access")))
            self.addCleanup(guard.assert_not_called)
        stack.enter_context(patch("ssl.SSLContext"))
        for protocol in ("HTTP", "HTTPS"):
            stack.enter_context(patch("http.client." + protocol + "Connection", side_effect=self.peer))
        self.events = []
        self.failure = None
        self.status = dict(source=SOURCE, service="drive", enabled=True, consent=GRANT, version=NEW,
                           count=2, checked=1800000000000, paired=True)
        self.files = {
            "config.json": CFG,
            "grant.json": dict(config=CFG, account=digest("drive", SUBJECT), source=SOURCE, consent=GRANT, running=True),
            "state.json": dict(consent=GRANT, result="ok", failures=0, next=1800000900),
            "provider.json": dict(client_id="fixture-id", client_secret="fixture-secret", refresh_token=SECRET),
            "ratchet.json": dict(password=SECRET),
        }
        with Store(self.directory) as store:
            for name, value in self.files.items():
                store.write(name, value)

    def peer(self, host, port=None, **options):
        connection = Mock()

        def request(method, path, *, headers, body=None):
            if host == "127.0.0.1":
                self.assertEqual((port, method, path), (CFG["port"], "POST", "/api"))
                response = self.ratchet(json.loads(body), headers)
            else:
                self.assertNotIn("Cookie", headers)
                response = self.google(host, method, path.partition("?")[0])
            connection.getresponse.return_value = response

        connection.request.side_effect = request
        return connection

    @staticmethod
    def reply(data, status=200, cookie=""):
        response = Mock(status=status)
        response.getheader.return_value = cookie
        response.read.return_value = json.dumps(data).encode()
        return response

    def ratchet(self, data, headers):
        operation = data["op"]
        self.events.append(data.get("action", operation))
        if operation == "login":
            self.assertEqual(data, dict(OWNER, op="login", password=SECRET))
            return self.reply({"data": True}, cookie=SESSION)
        self.assertEqual(headers["Cookie"], SESSION)
        if operation == "me":
            return self.reply({"data": dict(OWNER, role="operator", authenticated=True, agendaAvailable=True)})
        if operation == "logout":
            return self.reply({"data": True})
        self.assertEqual(data, dict(op="agenda", action="sync-status", expected=OWNER, source=SOURCE, service="drive"))
        return self.reply({"data": self.status})

    def google(self, host, method, path):
        self.events.append(path)
        if host == "oauth2.googleapis.com":
            self.assertEqual((method, path), ("POST", GOOGLE[0]))
            if self.failure == "expired":
                return self.reply(dict(error="invalid_grant", error_description=SECRET), 400)
            return self.reply(dict(access_token=TOKEN, token_type="Bearer", expires_in=3600,
                                   scope="openid https://www.googleapis.com/auth/drive.metadata.readonly"))
        if host == "openidconnect.googleapis.com":
            self.assertEqual((method, path), ("GET", GOOGLE[1]))
            return self.reply(dict(sub="replacement" if self.failure == "account" else SUBJECT))
        self.assertEqual((host, method, path), ("www.googleapis.com", "GET", GOOGLE[2]))
        if self.failure == "renewed":
            self.status.update(consent=NEW)
        folder = "replacement" if self.failure == "folder" else CFG["identifier"]
        return self.reply(dict(id=folder, mimeType="application/vnd.google-apps.folder",
                               version="1", trashed=False, capabilities=dict(canListChildren=True)))

    def snapshot(self):
        paths = (self.directory / name for name in self.files)
        return {p.name: (p.stat().st_ino, p.stat().st_mtime_ns, p.read_bytes()) for p in paths}

    def install(self, failure, expected_reads):
        self.events.clear()
        self.failure = failure
        before = self.snapshot()
        out = Terminal()

        def approve(prompt):
            self.assertIn("INSTALL", prompt)
            self.assertEqual(self.events, [])
            self.events.append("approved")
            return "INSTALL"

        with (ExitStack() as guards, patch("sys.stdin", Terminal()), redirect_stdout(out), redirect_stderr(out),
              patch("builtins.input", side_effect=approve)):
            if failure:
                for target, name in ((Store, "write"), (Store, "delete"), (AgentFile, "create")):
                    write = guards.enter_context(patch.object(target, name, side_effect=AssertionError("Preflight write")))
                    guards.callback(write.assert_not_called)
            result = sync.main(["background", "install", str(self.directory)])
        text = out.getvalue()
        self.assertEqual(result, int(bool(failure)), text)
        for hidden in (SUBJECT, TOKEN, SESSION, SOURCE, GRANT, SECRET, "Sync failed.", "Traceback"):
            self.assertNotIn(hidden, text)
        if failure in ("revoked", "expired", "account", "renewed"):
            self.assertIn('sync status "$store"', text)
        self.assertEqual(self.events[:4], ["approved", "login", "me", "sync-status"])
        self.assertEqual([event for event in self.events if event.startswith("/")], expected_reads)
        self.assertEqual(self.events[-1], "logout" if failure else "bootstrap")
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.login.unexpected, [])
        self.assertEqual(self.login.changes, [] if failure else ["bootstrap"])
        self.assertFalse((self.directory / "agent-pending.json").exists())
        self.assertEqual((self.directory / "agent.json").exists(), not failure)
        self.assertEqual(self.plist.exists(), not failure)

    def test_revoked_server_consent_stops_before_token_refresh(self):
        self.status.update(enabled=False)
        self.install("revoked", [])

    def test_expired_or_replaced_provider_account_never_reaches_drive(self):
        self.install("expired", GOOGLE[:1])
        self.install("account", GOOGLE[:2])

    def test_swapped_folder_or_renewed_grant_during_metadata_cannot_install(self):
        self.install("folder", GOOGLE)
        self.install("renewed", GOOGLE)
        self.assertEqual(self.events[-3:], [GOOGLE[-1], "sync-status", "logout"])

    def test_only_metadata_and_fresh_consent_before_bootstrap(self):
        self.install(None, GOOGLE)
        self.assertEqual(self.events[-4:], [GOOGLE[-1], "sync-status", "logout", "bootstrap"])

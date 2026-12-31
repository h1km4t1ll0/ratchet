"""Transport boundaries. All HTTP connections are replaced before use."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.telegram.__main__ import options, run
from runtime.telegram.transport import Backoff, Disconnected, Ratchet, Telegram, Unavailable


OWNER = dict(tenant="studio", username="tester")
IDENTITY = dict(OWNER, authenticated=True, role="operator", radarEnabled=True, inboxAvailable=True)
COOKIE = "ratchet_session=" + "a" * 64
TOKEN = "123456789:" + "test" * 8
CARD = dict(id="68004322-cd7b-420e-b3d1-5264fda89717", vote=0, seen=False, created=1)
ARGS = ["--tenant", "studio", "--username", "tester", "--telegram-user", "1256", "--allow-delivery"]


def response(payload, status=200, cookie=""):
    result = Mock(status=status)
    result.read.return_value = json.dumps(payload).encode()
    result.getheader.return_value = cookie
    return result


def success(value):
    return response({"data": value})


def logged_in():
    return [response({"data": True}, cookie=COOKIE + "; Path=/; HttpOnly"), success(IDENTITY)]


class TransportTests(TestCase):
    def setUp(self):
        for name in ("HTTPConnection", "HTTPSConnection"):
            connection = patch("runtime.telegram.transport.http.client." + name)
            setattr(self, name, connection.start())
            self.addCleanup(connection.stop)
        self.local = self.HTTPConnection.return_value
        self.tls = self.HTTPSConnection.return_value
        self.account = Ratchet(7341, **OWNER)

    def test_vote_checked_against_exact_tenant_username_and_returned_card(self):
        self.local.getresponse.side_effect = [
            *logged_in(), success(IDENTITY), success({"messages": [CARD]}),
            success(IDENTITY), success({"messages": [dict(CARD, vote=-1)]}), success(True),
        ]
        self.account.login("fixture")
        self.assertEqual(self.account.read(), [CARD])
        self.account.vote(CARD["id"], -1)
        self.account.logout()
        self.HTTPConnection.assert_called_with("127.0.0.1", 7341, timeout=8)
        self.HTTPSConnection.assert_not_called()
        calls = self.local.request.call_args_list
        bodies = [json.loads(c.args[2]) for c in calls]
        self.assertEqual(bodies, [
            dict(op="login", password="fixture", **OWNER), {"op": "me"}, {"op": "me"},
            dict(op="inbox", action="read", expected=OWNER),
            {"op": "me"}, dict(op="inbox", action="vote", expected=OWNER, id=CARD["id"], vote=-1),
            {"op": "logout"},
        ])
        for i, call in enumerate(calls):
            self.assertEqual(call.args[:2], ("POST", "/api"))
            self.assertEqual(call.args[3]["X-Ratchet"], "1")
            self.assertEqual(call.args[3].get("Cookie"), COOKIE if i else None)
        with self.assertRaises(Disconnected):
            self.account.read()

    def test_failed_or_changed_owner_stops_before_inbox(self):
        for change in (dict(tenant="default"), dict(username="someone"), dict(role="viewer"),
                       dict(authenticated=False), dict(radarEnabled=False), dict(inboxAvailable=False)):
            self.local.getresponse.side_effect = [*logged_in(), success(dict(IDENTITY, **change))]
            self.account.login("fixture")
            with self.assertRaises(Disconnected):
                self.account.read()
        self.assertFalse(any(json.loads(call.args[2])["op"] == "inbox" for call in self.local.request.call_args_list))

    def test_no_vote_success_on_mismatched_response(self):
        self.local.getresponse.side_effect = [*logged_in(), success(IDENTITY), success({"messages": [CARD]}),
                                              success(IDENTITY), response({"error": "race"}, status=400)]
        self.account.login("fixture")
        with self.assertRaises(Unavailable):
            self.account.vote(CARD["id"], 1)
        with self.assertRaises(Unavailable):
            self.account.vote(CARD["id"], 1)

    def test_invalid_identity_cookie_or_duplicate_rows(self):
        self.local.getresponse.side_effect = [response({"data": True}, cookie="other=bad"),
                                              *logged_in(), success(IDENTITY), success({"messages": [CARD, CARD]})]
        with self.assertRaises(Disconnected):
            self.account.login("fixture")
        self.account.login("fixture")
        with self.assertRaises(Disconnected):
            self.account.read()

    def test_https_fixed_endpoint_no_proxy_or_redirect(self):
        client = Telegram(TOKEN)
        self.tls.getresponse.side_effect = [response({"ok": True, "result": []}), response({}, status=302)]
        self.assertEqual(client.call("getUpdates", offset=4), [])
        self.assertEqual(self.HTTPSConnection.call_args.args, ("api.telegram.org",))
        self.assertEqual(self.HTTPSConnection.call_args.kwargs["timeout"], 18)
        self.assertTrue(self.HTTPSConnection.call_args.kwargs["context"].check_hostname)
        sent = self.tls.request.call_args.args
        self.assertEqual(sent[0:2], ("POST", "/bot" + TOKEN + "/getUpdates"))
        self.assertEqual(sent[3], {"Content-Type": "application/json"})
        with self.assertRaises(Disconnected):
            client.call("getMe")
        with self.assertRaises(ValueError):
            client.call("getFile")
        self.assertEqual(self.tls.request.call_count, 2)
        self.HTTPConnection.assert_not_called()

    def test_timeouts_flood_control_and_redaction(self):
        client = Telegram(TOKEN)
        self.tls.getresponse.side_effect = [
            TimeoutError(TOKEN), response({"parameters": {"retry_after": 15}}, status=429),
            response({"description": TOKEN}, status=401),
        ]
        with self.assertRaises(Unavailable) as interrupted:
            client.call("sendMessage")
        self.assertNotIn(TOKEN, str(interrupted.exception))
        with self.assertRaises(Backoff) as retry:
            client.call("getUpdates")
        self.assertEqual(retry.exception.seconds, 15)
        with self.assertRaises(Disconnected) as stopped:
            client.call("getMe")
        self.assertNotIn(TOKEN, str(stopped.exception))
        self.assertEqual(self.tls.close.call_count, 3)

    def test_consent_and_no_piped_secrets(self):
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            options(ARGS[:-1])
        with patch("sys.stdin.isatty", return_value=False), self.assertRaises(Disconnected):
            run(options(ARGS))
        self.HTTPConnection.assert_not_called()
        self.HTTPSConnection.assert_not_called()

    def test_cli_stops_and_closes_session(self):
        output = StringIO()
        self.local.getresponse.side_effect = [*logged_in(), success(True)]
        self.tls.getresponse.side_effect = [
            response({"ok": True, "result": {"id": 123456789, "is_bot": True, "username": "fixturebot"}}),
            KeyboardInterrupt(),
        ]
        with redirect_stdout(output), patch("sys.stdin.isatty", return_value=True), \
                patch("sys.stdout.isatty", return_value=True), \
                patch("getpass.getpass", side_effect=[TOKEN, "local-secret"]), self.assertRaises(KeyboardInterrupt):
            run(options(ARGS))
        self.assertEqual(json.loads(self.local.request.call_args.args[2]), {"op": "logout"})
        self.assertNotIn("local-secret", str(self.tls.request.call_args_list) + output.getvalue())
        self.assertNotIn(TOKEN, str(self.local.request.call_args_list) + output.getvalue())
        self.assertNotIn(COOKIE, str(self.tls.request.call_args_list) + output.getvalue())

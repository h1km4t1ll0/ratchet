"""Fake connection tests for transport, identity, revisions and write receipts."""

from contextlib import redirect_stderr
from io import StringIO
import json
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.personal.__main__ import options
from runtime.personal.client import Agenda, Problem, Remote, Revoked
from runtime.personal.sources import calendar_sources, github_source


OWNER = dict(tenant="studio", username="tester")
SESSION = "ratchet_session=" + "a" * 64
IDENTITY = dict(OWNER, authenticated=True, role="operator", agendaAvailable=True, radarEnabled=False)
BEFORE = dict(revision="11101101-6705-4ebe-9786-acf0001fbd82", calendar=4)
AFTER = dict(revision="ed64f102-dc86-4840-9e36-98bf40263254", calendar=1)
EVENT = dict(id="e"*32, title="Selected", start=1900000000000, end=1900003600000)
TOKEN = "fixture-test-token"


def reply(payload, status=200, cookie=""):
    response = Mock(status=status)
    response.read.return_value = json.dumps(payload).encode()
    response.getheader.return_value = cookie
    return response


def local(data):
    return reply({"data": data})


def authorized():
    return [reply({"data": True}, cookie=SESSION + "; HttpOnly"), local(IDENTITY), local(BEFORE)]


class PersonalAPI(TestCase):
    def setUp(self):
        for kind in ("HTTPConnection", "HTTPSConnection"):
            connection = patch("runtime.personal.client.http.client." + kind)
            setattr(self, kind, connection.start())
            self.addCleanup(connection.stop)
        self.local = self.HTTPConnection.return_value
        self.tls = self.HTTPSConnection.return_value
        self.account = Agenda(7341, **OWNER)

    def test_explicit_scope_required(self):
        for args in ([], ["--save", "--calendar"], ["--days", "91", "--calendar"]):
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                options(args)
        self.HTTPConnection.assert_not_called()
        self.HTTPSConnection.assert_not_called()

    def test_source_authorizations_and_no_redirects(self):
        self.tls.getresponse.side_effect = [
            reply({"items": []}), reply({"data": dict(repository=dict(id="R_xyz", nameWithOwner="studio/app"))}),
            reply({}, status=302), TimeoutError(TOKEN),
        ]
        calendar = Remote("calendar", TOKEN)
        calendar_sources(calendar)
        self.HTTPSConnection.assert_called_with("www.googleapis.com", timeout=15, context=calendar._tls)
        self.assertTrue(calendar._tls.check_hostname)
        github = Remote("github", TOKEN + "second")
        github_source(github, "studio/app")
        self.HTTPSConnection.assert_called_with("api.github.com", timeout=15, context=github._tls)
        for _ in range(2):
            with self.assertRaises(Problem) as failure:
                calendar_sources(calendar)
            self.assertNotIn(TOKEN, str(failure.exception))
        self.assertEqual(self.tls.request.call_count, 4)
        one, two = self.tls.request.call_args_list[:2]
        self.assertEqual(one.args[0], "GET")
        self.assertEqual(two.args, ("POST", "/graphql"))
        self.assertIn("minAccessRole=owner", one.args[1])
        self.assertNotIn(TOKEN, one.args[1])
        self.assertEqual(one.kwargs["headers"]["Authorization"], "Bearer " + TOKEN)
        self.assertEqual(two.kwargs["headers"]["Authorization"], "Bearer " + TOKEN + "second")
        self.assertNotIn("Cookie", two.kwargs["headers"])
        self.assertNotIn("issues", json.loads(two.kwargs["body"])["query"])
        self.HTTPConnection.assert_not_called()

    def test_provider_and_query_boundaries(self):
        github, drive = Remote("github", TOKEN), Remote("drive", TOKEN)
        for action in (lambda: github.get("/drive/v3/files"), lambda: drive.get("/calendar/v3/events"),
                       lambda: drive.get("https://evil.invalid"), lambda: drive.query("query Foo {}", {}),
                       lambda: github.query("mutation Write {}", {}), lambda: Remote("drive", TOKEN+"\nX: y")):
            with self.assertRaises(Problem):
                action()
        self.HTTPSConnection.assert_not_called()

    def test_ambiguous_remote_collection_cannot_erase_a_snapshot(self):
        response = reply({})
        response.read.return_value = b'{"files":[{"id":"private"}],"files":[]}'
        self.tls.getresponse.return_value = response
        with self.assertRaises(Problem) as failure:
            Remote("drive", TOKEN).get("/drive/v3/files")
        self.assertNotIn("private", str(failure.exception))

    def test_login_refusal_stops_polling_but_an_outage_can_retry(self):
        self.local.getresponse.side_effect = [
            reply({"error": "Check your login details or try again in five minutes"}, 400),
            reply({"error": "Database unavailable"}, 400),
        ]
        with self.assertRaises(Revoked):
            self.account.login("synthetic-login")
        with self.assertRaises(Problem) as failure:
            self.account.login("synthetic-login")
        self.assertNotIsInstance(failure.exception, Revoked)
        self.HTTPSConnection.assert_not_called()

    def test_agenda_single_private_replacement_then_logout(self):
        self.local.getresponse.side_effect = [*authorized(), local(IDENTITY), local(BEFORE), local(AFTER), local(True)]
        self.account.login("private")
        snapshot = self.account.read()
        self.account.replace(snapshot, [EVENT])
        self.account.logout()
        self.HTTPConnection.assert_called_with("127.0.0.1", 7341, timeout=10)
        self.HTTPSConnection.assert_not_called()
        calls = self.local.request.call_args_list
        bodies = [json.loads(c.kwargs["body"]) for c in calls]
        self.assertEqual(bodies, [
            dict(op="login", password="private", **OWNER), {"op": "me"},
            dict(op="agenda", action="read", expected=OWNER), {"op": "me"},
            dict(op="agenda", action="read", expected=OWNER),
            dict(op="agenda", action="calendar", expected=OWNER, revision=BEFORE["revision"], events=[EVENT]),
            dict(op="logout"),
        ])
        for i, c in enumerate(calls):
            self.assertEqual(c.args, ("POST", "/api"))
            self.assertEqual(c.kwargs["headers"]["X-Ratchet"], "1")
            self.assertEqual(c.kwargs["headers"].get("Cookie"), SESSION if i else None)

    def test_changed_destination_never_replaces(self):
        for responses in ([local(dict(IDENTITY, tenant="other"))], [local(dict(IDENTITY, role="viewer"))],
                          [local(IDENTITY), local(AFTER)], [local(IDENTITY), local(dict(BEFORE, calendar=3))]):
            self.local.getresponse.side_effect = [*authorized(), *responses]
            self.account.login("private")
            before = self.account.read()
            with self.assertRaises(Problem):
                self.account.replace(before, [EVENT])
        self.assertFalse(any(json.loads(call.kwargs["body"]).get("action") == "calendar"
                             for call in self.local.request.call_args_list))

    def test_no_retry_after_unknown_commit(self):
        for response in (TimeoutError(), local(BEFORE), local(dict(AFTER, calendar=0))):
            self.local.request.reset_mock()
            self.local.getresponse.side_effect = [*authorized(), local(IDENTITY), local(BEFORE), response]
            self.account.login("private")
            before = self.account.read()
            with self.assertRaisesRegex(Problem, "Check Calendar"):
                self.account.replace(before, [EVENT])
            self.assertEqual(len([c for c in self.local.request.call_args_list
                                  if json.loads(c.kwargs["body"]).get("action") == "calendar"]), 1)

    def test_refuse_empty_or_duplicate_snapshot(self):
        for events in ([], [EVENT, EVENT], [EVENT]*101, [dict(EVENT, body="secret")], [dict(EVENT, start=True)]):
            with self.assertRaises(Problem):
                self.account.replace(BEFORE, events)
        self.HTTPConnection.assert_not_called()

"""Offline account binding, OAuth transport and error handling."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
import ssl
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.parse import parse_qs

from runtime.personal.client import Problem, Remote, Revoked
from runtime.personal.sync_auth import authorize


GOOGLE = dict(client_id="fixture-client", client_secret="private+fixture&secret",
              refresh_token="fixture//refresh=abc+123")
ACCESS = "fixture.oauth-access"
GITHUB = dict(token="fixture-github-token")
CALENDAR = ("https://www.googleapis.com/auth/calendar.events.owned.readonly openid "
            "https://www.googleapis.com/auth/calendar.calendarlist.readonly")
DRIVE = "openid https://www.googleapis.com/auth/drive.metadata.readonly"
GRANT = dict(access_token=ACCESS, token_type="Bearer", expires_in=3600, scope=CALENDAR)


def reply(payload, status=200):
    response = Mock(status=status)
    response.read.return_value = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
    response.getheader.return_value = ""
    return response


class Authorization(TestCase):
    def setUp(self):
        connection = patch("http.client.HTTPSConnection")
        self.connect = connection.start()
        self.addCleanup(connection.stop)
        self.tls = self.connect.return_value

    def reject(self, expected, *responses, service="calendar", credentials=GOOGLE):
        self.connect.reset_mock()
        self.tls.getresponse.side_effect = responses
        output = StringIO()
        with redirect_stdout(output), redirect_stderr(output), self.assertRaises(Problem) as failure:
            authorize(service, credentials)
        self.assertIs(type(failure.exception), expected)
        for value in (*GOOGLE.values(), ACCESS, GITHUB["token"]):
            self.assertNotIn(value, str(failure.exception) + output.getvalue())
        self.assertEqual(self.tls.close.call_count, len(responses))

    def test_google_refresh_then_subject_and_separate_access_header(self):
        for service, scope in (("calendar", CALENDAR), ("drive", DRIVE)):
            self.connect.reset_mock()
            self.tls.getresponse.side_effect = [
                reply(dict(GRANT, scope=scope)), reply(dict(sub="001234", email="private@example.org")),
                reply({"items": []})]
            api, account = authorize(service, GOOGLE)
            self.assertEqual(account, "001234")
            self.assertIsInstance(api, Remote)
            api.get("/" + service + "/v3/snapshot")
            self.assertEqual([call.args for call in self.connect.call_args_list],
                             [("oauth2.googleapis.com",), ("openidconnect.googleapis.com",), ("www.googleapis.com",)])
            for call in self.connect.call_args_list:
                self.assertEqual(call.kwargs["timeout"], 15)
                context = call.kwargs["context"]
                self.assertTrue(context.check_hostname)
                self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            token, info, data = self.tls.request.call_args_list
            self.assertEqual(token.args, ("POST", "/token"))
            self.assertEqual(token.kwargs["headers"]["Content-Type"], "application/x-www-form-urlencoded")
            self.assertNotIn("Authorization", token.kwargs["headers"])
            self.assertEqual(parse_qs(token.kwargs["body"].decode("ascii"), strict_parsing=True),
                             {k: [v] for k, v in dict(GOOGLE, grant_type="refresh_token").items()})
            self.assertEqual(info.args, ("GET", "/v1/userinfo"))
            self.assertIsNone(info.kwargs.get("body"))
            for request in (info, data):
                self.assertEqual(request.kwargs["headers"]["Authorization"], "Bearer " + ACCESS)
                self.assertNotIn("Cookie", request.kwargs["headers"])
                for secret in GOOGLE.values():
                    self.assertNotIn(secret, str(request))
            self.assertEqual(self.tls.close.call_count, 3)

    def test_each_call_rechecks_the_current_subject(self):
        self.tls.getresponse.side_effect = [
            reply(GRANT), reply(dict(sub="one")), reply(GRANT), reply(dict(sub="two"))]
        first, one = authorize("calendar", GOOGLE)
        second, two = authorize("calendar", GOOGLE)
        self.assertEqual((one, two), ("one", "two"))
        self.assertIsNot(first, second)
        self.assertEqual(self.tls.close.call_count, 4)

    def test_github_reads_only_viewer_id(self):
        self.tls.getresponse.return_value = reply(dict(data=dict(viewer=dict(id="MDQ6VXNlcjE=", login="ignored"))))
        api, account = authorize("github", GITHUB)
        self.assertIsInstance(api, Remote)
        self.assertEqual(account, "MDQ6VXNlcjE=")
        self.assertEqual(self.connect.call_args.args, ("api.github.com",))
        request = self.tls.request.call_args
        self.assertEqual(request.args, ("POST", "/graphql"))
        self.assertEqual(request.kwargs["headers"]["Authorization"], "Bearer " + GITHUB["token"])
        self.assertEqual(json.loads(request.kwargs["body"]), {"query": "query { viewer { id } }", "variables": {}})

    def test_wrong_credentials_never_leave_the_process(self):
        for service, values in (("other", GOOGLE), ("calendar", []), ("drive", GITHUB), ("github", GOOGLE),
                                ("calendar", dict(GOOGLE, url="https://example.invalid")),
                                ("calendar", dict(GOOGLE, refresh_token=None)),
                                ("calendar", dict(GOOGLE, client_secret="")), ("drive", dict(GOOGLE, client_id="a\nb")),
                                ("drive", dict(GOOGLE, refresh_token="a" * 4097)), ("github", dict(GITHUB, extra="x")),
                                ("github", {"token": 7}), ("github", dict(token=GITHUB["token"] + "\r\n"))):
            with self.assertRaises(Problem):
                authorize(service, values)
        self.connect.assert_not_called()

    def test_revocation_gates_token_refresh_viewer_and_userinfo(self):
        for service, creds in (("github", GITHUB), ("calendar", GOOGLE)):
            with self.assertRaises(Revoked):
                authorize(service, creds, before_read=Mock(side_effect=Revoked()))
            self.connect.assert_not_called()
        self.tls.getresponse.return_value = reply(GRANT)
        gate = Mock(side_effect=[None, Revoked()])
        with self.assertRaises(Revoked):
            authorize("calendar", GOOGLE, before_read=gate)
        self.assertEqual(gate.call_count, 2)
        self.connect.assert_called_once()
        self.assertEqual(self.connect.call_args.args, ("oauth2.googleapis.com",))

    def test_changed_google_grant_stops_before_userinfo(self):
        for scope in (DRIVE, CALENDAR.replace("openid ", ""), CALENDAR.split(" ", 1)[1],
                      CALENDAR + " https://www.googleapis.com/auth/calendar"):
            self.reject(Revoked, reply(dict(GRANT, scope=scope)))

    def test_expired_or_revoked_credentials(self):
        for reason in ("invalid_grant", "invalid_client", "unauthorized_client", "access_denied"):
            self.reject(Revoked, reply(dict(error=reason, error_description=GOOGLE["refresh_token"]), 400))
        self.reject(Revoked, reply(b"unauthorized", 401))
        self.reject(Revoked, reply(GRANT), reply(ACCESS.encode(), 401))
        self.reject(Revoked, reply(GITHUB, 401), service="github", credentials=GITHUB)

    def test_transient_failures_are_redacted_and_never_follow_redirects(self):
        for status in (302, 400, 403, 429, 500, 503):
            self.reject(Problem, reply(dict(error="temporarily_unavailable", message=ACCESS), status))
        self.reject(Problem, TimeoutError(GOOGLE["client_secret"]))
        self.reject(Problem, reply(GRANT), TimeoutError(ACCESS))
        self.reject(Problem, reply(GRANT), reply(dict(error="unavailable"), 503))
        self.reject(Problem, reply(GITHUB, 403), service="github", credentials=GITHUB)
        self.reject(Problem, reply(dict(errors=[GITHUB], data=dict(viewer=dict(id="user")))),
                    service="github", credentials=GITHUB)

    def test_unknown_grants_and_malformed_replies_never_authorize(self):
        for broken in ([], b"{", b"x" * 70000, dict(GRANT, error="unexpected"), dict(GRANT, expires_in=True),
                       dict(GRANT, expires_in=0), dict(GRANT, token_type="Basic"), dict(GRANT, scope=None),
                       dict(GRANT, access_token=3), dict(GRANT, access_token=ACCESS + "\n")):
            self.reject(Problem, reply(broken))
        self.reject(Problem, reply({k: v for k, v in GRANT.items() if k != "scope"}))
        self.reject(Problem, reply(GRANT), reply(b'{"sub":"a","sub":"b"}'))
        for value in (None, 42, "", "unsafe\n", "a" * 256):
            self.reject(Problem, reply(GRANT), reply(dict(sub=value)))
            self.reject(Problem, reply(dict(data=dict(viewer=dict(id=value)))), service="github", credentials=GITHUB)
        self.reject(Problem, reply(GRANT), reply(dict(email="person@example.org")))
        self.reject(Problem, reply(dict(data=dict(viewer=None))), service="github", credentials=GITHUB)

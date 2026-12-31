"""Desktop Google OAuth on synthetic browser and TLS transports."""

from base64 import urlsafe_b64encode
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
from io import StringIO
import json
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from runtime.personal.client import Problem, Remote
from runtime.personal.connect_google import google


CLIENT = "123-fixture.apps.googleusercontent.com"
SECRET = "fixture-secret+&="
REDIRECT = "http://127.0.0.1:43210/"
STATE = "fixture-state-" + "0" * 32
CODE = "4/fixture+code&="
SCOPES = {
    "calendar": ("openid email https://www.googleapis.com/auth/calendar.events.owned.readonly "
                 "https://www.googleapis.com/auth/calendar.calendarlist.readonly"),
    "drive": "openid email https://www.googleapis.com/auth/drive.metadata.readonly",
}
ACCESS = dict(access_token="fixture-access", token_type="Bearer", expires_in=3600, scope=SCOPES["drive"])
OFFLINE = dict(ACCESS, refresh_token="fixture-refresh+&=", id_token="ignored")
RENEWED = dict(ACCESS, access_token="renewed-fixture-access")
ACCOUNT = {"sub": "000123", "email": "unused@example.invalid"}


def reply(value, status=200):
    response = Mock(status=status)
    response.getheader.return_value = ""
    response.read.return_value = value if isinstance(value, bytes) else json.dumps(value).encode()
    return response


class GoogleConnect(TestCase):
    def setUp(self):
        transport = patch("http.client.HTTPSConnection")
        self.connect = transport.start()
        self.addCleanup(transport.stop)
        self.tls = self.connect.return_value

    def ask(self, build_url):
        self.url = build_url(REDIRECT, STATE)
        return CODE, REDIRECT

    def test_fresh_pkce_consent_for_exact_source_and_verified_refresh(self):
        previous = None
        for service, scope in SCOPES.items():
            self.connect.reset_mock()
            self.tls.getresponse.side_effect = [
                reply(dict(OFFLINE, scope=scope)), reply(ACCOUNT),
                reply(dict(RENEWED, scope=scope.replace("email", "https://www.googleapis.com/auth/userinfo.email"))), reply({"sub": ACCOUNT["sub"]}), reply({"items": []})]
            credentials, api, subject = google(service, CLIENT, SECRET, self.ask)
            self.assertEqual(credentials, dict(client_id=CLIENT, client_secret=SECRET,
                                               refresh_token=OFFLINE["refresh_token"]))
            self.assertIsInstance(api, Remote)
            self.assertEqual(subject, ACCOUNT["sub"])
            api.get("/" + service + "/v3/snapshot")
            self.assertEqual([call.args[0] for call in self.connect.call_args_list],
                             ["oauth2.googleapis.com", "openidconnect.googleapis.com"] * 2 + ["www.googleapis.com"])
            exchange, initial, refresh, check, read = self.tls.request.call_args_list
            self.assertEqual(exchange.args, ("POST", "/token"))
            self.assertEqual(exchange.kwargs["headers"], {"Content-Type": "application/x-www-form-urlencoded"})
            form = parse_qs(exchange.kwargs["body"].decode("ascii"), strict_parsing=True)
            verifier, = form.pop("code_verifier")
            self.assertRegex(verifier, r"^[A-Za-z0-9._~-]{43,128}$")
            self.assertNotEqual(verifier, previous)
            previous = verifier
            self.assertEqual(form, dict(code=[CODE], grant_type=["authorization_code"], client_id=[CLIENT],
                                        client_secret=[SECRET], redirect_uri=[REDIRECT]))
            challenge = urlsafe_b64encode(sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode()
            url = urlsplit(self.url)
            self.assertEqual(url._replace(query="").geturl(), "https://accounts.google.com/o/oauth2/v2/auth")
            query = parse_qs(url.query, strict_parsing=True)
            self.assertEqual(sorted(query["scope"][0].split()), sorted(scope.split()))
            self.assertTrue(query["scope"][0].startswith("openid email "))
            self.assertEqual(query["state"], [STATE])
            self.assertEqual(query["access_type"], ["offline"])
            self.assertEqual(sorted(query["prompt"][0].split()), ["consent", "select_account"])
            self.assertEqual(query["response_type"], ["code"])
            self.assertEqual(query["client_id"], [CLIENT])
            self.assertEqual(query["redirect_uri"], [REDIRECT])
            self.assertEqual(query["code_challenge_method"], ["S256"])
            self.assertEqual(query["code_challenge"], [challenge])
            for value in (verifier, SECRET, CODE, OFFLINE["refresh_token"], ACCESS["access_token"]):
                self.assertNotIn([value], query.values())
            self.assertNotIn("include_granted_scopes", query)
            self.assertEqual(parse_qs(refresh.kwargs["body"].decode("ascii")),
                             {k: [v] for k, v in dict(credentials, grant_type="refresh_token").items()})
            self.assertEqual(initial.args, ("GET", "/v1/userinfo"))
            self.assertEqual(check.args, initial.args)
            self.assertEqual(initial.kwargs["headers"]["Authorization"], "Bearer " + ACCESS["access_token"])
            for call in (check, read):
                self.assertEqual(call.kwargs["headers"]["Authorization"], "Bearer " + RENEWED["access_token"])

    def reject(self, *responses, ask=None):
        self.connect.reset_mock()
        self.tls.getresponse.side_effect = responses
        output = StringIO()
        with redirect_stdout(output), redirect_stderr(output), self.assertRaises(Problem) as failure:
            google("drive", CLIENT, SECRET, ask or self.ask)
        self.assertEqual(self.connect.call_count, len(responses))
        for value in (CODE, STATE, SECRET, ACCESS["access_token"], OFFLINE["refresh_token"], ACCOUNT["email"]):
            self.assertNotIn(value, str(failure.exception) + output.getvalue())

    def test_invalid_client_or_service_never_opens_browser(self):
        ask = Mock()
        for service, client, secret in (("github", CLIENT, SECRET), ("drive", "arbitrary", SECRET),
                                        ("drive", SECRET, SECRET), ("drive", CLIENT, None),
                                        ("drive", CLIENT, ""), ("drive", CLIENT, "bad\nsecret")):
            with self.assertRaises(Problem):
                google(service, client, secret, ask)
        ask.assert_not_called()
        self.connect.assert_not_called()

    def test_rejects_unbound_or_invalid_callbacks(self):
        self.reject(ask=lambda build: (CODE, REDIRECT))
        self.reject(ask=lambda build: None)
        self.reject(ask=lambda build: (CODE, REDIRECT + "other") if build(REDIRECT, STATE) else None)
        self.reject(ask=lambda build: ("bad\n", REDIRECT) if build(REDIRECT, STATE) else None)
        for uri in (None, "http://127.0.0.1:65536/", "http://127.0.0.1:80@other.invalid/", "https://example.invalid/"):
            self.reject(ask=lambda build: (CODE, uri) if build(uri, STATE) else None)

    def test_refuses_missing_refresh_and_malformed_or_broader_grants_before_userinfo(self):
        for grant in (ACCESS, dict(OFFLINE, refresh_token=""), dict(OFFLINE, refresh_token="invalid\n"),
                      dict(OFFLINE, refresh_token=3), dict(OFFLINE, access_token="invalid\n"),
                      dict(OFFLINE, scope=SCOPES["drive"] + " email"), dict(OFFLINE, scope="openid"),
                      dict(OFFLINE, scope=SCOPES["drive"] + " openid"),
                      dict(OFFLINE, scope=SCOPES["drive"].replace("email ", "")),
                      dict(OFFLINE, scope=SCOPES["drive"] + " profile"),
                      dict(OFFLINE, token_type="Basic"), dict(OFFLINE, expires_in=True),
                      b'{"scope":"openid","scope":"openid"}', b'not-json', []):
            self.reject(reply(grant))

    def test_wrong_account_or_scope_on_refresh(self):
        self.reject(reply(OFFLINE), reply({"email": ACCOUNT["email"]}))
        self.reject(reply(OFFLINE), reply(ACCOUNT), reply(dict(RENEWED, scope=SCOPES["calendar"])))
        self.reject(reply(OFFLINE), reply(ACCOUNT), reply(RENEWED), reply(dict(ACCOUNT, sub="123")))

    def test_no_redirects_or_raw_provider_errors(self):
        self.reject(reply({"error": "invalid_grant", "error_description": SECRET}, 400))
        self.reject(reply(OFFLINE, 302))
        self.reject(TimeoutError(CODE))
        self.reject(reply(OFFLINE), TimeoutError(ACCESS["access_token"]))

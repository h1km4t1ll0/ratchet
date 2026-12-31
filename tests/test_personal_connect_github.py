"""GitHub OAuth App sign-in with a synthetic browser and HTTPS transport."""

from base64 import urlsafe_b64encode
from contextlib import redirect_stderr, redirect_stdout
from hashlib import sha256
from io import StringIO
import json
import ssl
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from runtime.personal.client import Problem, Remote
from runtime.personal.connect_github import github


CLIENT = "Ov23liSyntheticApp01"
SECRET = "fixture-secret+&="
REDIRECT = "http://127.0.0.1:41234/"
STATE = "fixture-state-" + "0" * 32
CODE = "fixture-code+&="
GRANT = dict(access_token="gho_fixture_public_only", scope="", token_type="bearer")
VIEWER = {"data": {"viewer": {"id": "U_fixture"}}}


def reply(value, status=200):
    response = Mock(status=status)
    response.getheader.return_value = ""
    response.read.return_value = value if isinstance(value, bytes) else json.dumps(value).encode()
    return response


class GitHubConnect(TestCase):
    def setUp(self):
        transport = patch("http.client.HTTPSConnection")
        self.connect = transport.start()
        self.addCleanup(transport.stop)
        self.tls = self.connect.return_value

    def ask(self, build_url):
        self.url = build_url(REDIRECT, STATE)
        return CODE, REDIRECT

    def test_account_picker_fresh_pkce_and_only_access_token_retained(self):
        previous = None
        for grant in (GRANT, dict(GRANT, token_type="Bearer", expires_in=28800, refresh_token="discard")):
            self.connect.reset_mock()
            self.tls.getresponse.side_effect = [reply(grant), reply(VIEWER)]
            credentials, api, subject = github(CLIENT, SECRET, self.ask)
            self.assertEqual(credentials, {"token": GRANT["access_token"]})
            self.assertIsInstance(api, Remote)
            self.assertEqual(subject, "U_fixture")
            self.assertEqual([call.args[0] for call in self.connect.call_args_list], ["github.com", "api.github.com"])
            for call in self.connect.call_args_list:
                self.assertEqual(call.kwargs["timeout"], 15)
                self.assertTrue(call.kwargs["context"].check_hostname)
                self.assertEqual(call.kwargs["context"].verify_mode, ssl.CERT_REQUIRED)
            exchange, identity = self.tls.request.call_args_list
            self.assertEqual(exchange.args, ("POST", "/login/oauth/access_token"))
            self.assertEqual(exchange.kwargs["headers"]["Accept"], "application/json")
            self.assertEqual(exchange.kwargs["headers"]["Content-Type"], "application/x-www-form-urlencoded")
            form = parse_qs(exchange.kwargs["body"].decode("ascii"), strict_parsing=True)
            verifier, = form.pop("code_verifier")
            self.assertRegex(verifier, r"^[A-Za-z0-9._~-]{43,128}$")
            self.assertNotEqual(verifier, previous)
            previous = verifier
            self.assertEqual(form, dict(code=[CODE], client_id=[CLIENT], client_secret=[SECRET],
                                        redirect_uri=[REDIRECT]))
            challenge = urlsafe_b64encode(sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode()
            url = urlsplit(self.url)
            self.assertEqual(url._replace(query="").geturl(), "https://github.com/login/oauth/authorize")
            query = parse_qs(url.query, strict_parsing=True, keep_blank_values=True)
            self.assertEqual(query, dict(client_id=[CLIENT], redirect_uri=[REDIRECT], state=[STATE],
                                         prompt=["select_account"], code_challenge_method=["S256"],
                                         code_challenge=[challenge]))
            self.assertEqual(identity.args, ("POST", "/graphql"))
            self.assertEqual(identity.kwargs["headers"]["Authorization"], "Bearer " + GRANT["access_token"])
            self.assertEqual(json.loads(identity.kwargs["body"]), dict(query="query { viewer { id } }", variables={}))

    def reject(self, *responses, ask=None):
        self.connect.reset_mock()
        self.tls.getresponse.side_effect = responses
        output = StringIO()
        with redirect_stdout(output), redirect_stderr(output), self.assertRaises(Problem) as failure:
            github(CLIENT, SECRET, ask or self.ask)
        self.assertEqual(self.connect.call_count, len(responses))
        self.assertEqual(self.tls.close.call_count, len(responses))
        for value in (CODE, STATE, SECRET, GRANT["access_token"]):
            self.assertNotIn(value, str(failure.exception) + output.getvalue())

    def test_wrong_client_does_not_open_browser(self):
        ask = Mock()
        for client, secret in ((None, SECRET), ("bad\n", SECRET), ("a" * 40, SECRET),
                               (CLIENT, CLIENT), (CLIENT, None), (CLIENT, ""), (CLIENT, "bad\n")):
            with self.assertRaises(Problem):
                github(client, secret, ask)
        ask.assert_not_called()
        self.connect.assert_not_called()

    def test_one_bound_loopback_callback_required(self):
        self.reject(ask=lambda build: (CODE, REDIRECT))
        self.reject(ask=lambda build: None)
        self.reject(ask=lambda build: (CODE, REDIRECT + "other") if build(REDIRECT, STATE) else None)
        self.reject(ask=lambda build: ("bad\n", REDIRECT) if build(REDIRECT, STATE) else None)
        self.reject(ask=lambda build: (CODE, REDIRECT) if build(REDIRECT, STATE) and build(REDIRECT, STATE) else None)
        for uri in (None, "http://127.0.0.1:65536/", "http://127.0.0.1:80@other.invalid/", "https://example.invalid/"):
            self.reject(ask=lambda build: (CODE, uri) if build(uri, STATE) else None)

    def test_scope_and_oauth_app_type_required_before_using_token(self):
        for scope in ("public_repo", "repo", "read:user", " ", None, []):
            self.reject(reply(dict(GRANT, scope=scope)))
        for token in ("ghu_app_grant", "ghp_personal_token", "gho_bad_header\n", None):
            self.reject(reply(dict(GRANT, access_token=token)))
        self.reject(reply(dict(access_token=GRANT["access_token"], token_type="bearer")))

    def test_refuses_redirects_oversized_ambiguous_malformed_or_denied_grants(self):
        self.reject(reply(GRANT, 302))
        self.reject(reply({"error_description": SECRET}, 400))
        self.reject(TimeoutError(CODE))
        for grant in (dict(GRANT, token_type="Basic"), dict(GRANT, error=SECRET), dict(GRANT, expires_in=False),
                      b'{"scope":"repo","scope":"","token_type":"bearer","access_token":"gho_fixture_public_only"}',
                      b' ' * 16384 + json.dumps(GRANT).encode(), b'not-json', []):
            self.reject(reply(grant))

    def test_verifies_viewer_before_returning(self):
        self.reject(reply(GRANT), TimeoutError(GRANT["access_token"]))
        self.reject(reply(GRANT), reply({"data": {"viewer": {"login": "fixture"}}}))
        self.reject(reply(GRANT), reply(dict(VIEWER, errors=[{"message": SECRET}])))

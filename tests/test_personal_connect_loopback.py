"""One-shot desktop OAuth callback using a synthetic browser on local sockets."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stderr, redirect_stdout
import http.client
from io import StringIO
import os
import socket
import time
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import urlencode, urlsplit

from runtime.personal import connect_loopback as flow
from runtime.personal.client import Problem


class Loopback(TestCase):
    endpoint = "https://accounts.google.com/o/oauth2/v2/auth"

    def build(self, redirect_uri, state):
        self.redirect_uri = redirect_uri
        self.state = state
        self.query = "/?" + urlencode({"state": state, "code": "4/synthetic+code", "scope": "openid"})
        self.url = self.endpoint + "?" + urlencode(
            {"redirect_uri": redirect_uri, "state": state})
        return self.url

    def request(self, target, hosts=None, method="GET", status=400):
        with closing(http.client.HTTPConnection("127.0.0.1", self.port, timeout=1)) as conn:
            conn.putrequest(method, target, skip_host=True)
            for host in hosts if hosts is not None else [self.host]:
                conn.putheader("Host", host)
            conn.endheaders()
            response = conn.getresponse()
            body = response.read().decode()
            self.assertEqual(response.status, status)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertEqual(response.getheader("Referrer-Policy"), "no-referrer")
            self.assertIn("frame-ancestors 'none'", response.getheader("Content-Security-Policy"))
            self.assertNotIn(self.state, body)
            self.assertNotIn("synthetic", body)
            if status == 303:
                self.assertEqual(response.getheader("Location"), self.picker)
                self.assertNotIn(self.state, response.getheader("Location"))
            elif status == 302:
                self.assertEqual(response.getheader("Location"), self.url)
            else:
                self.assertIsNone(response.getheader("Location"))

    def run_flow(self, visit, denied=False, provider="google", picker=None):
        self.picker = picker
        self.endpoint = ("https://github.com/login/oauth/authorize" if provider == "github"
                         else "https://accounts.google.com/o/oauth2/v2/auth")
        output = StringIO()

        def launch(url):
            local = urlsplit(url)
            self.host, self.port = local.netloc, local.port
            self.assertEqual(self.redirect_uri, f"http://127.0.0.1:{self.port}/")
            self.assertTrue(url.startswith(self.redirect_uri + "start/"))
            self.assertNotIn(self.state, url)
            self.assertNotIn("?", url)
            self.visitor = pool.submit(visit, local.path)

        with (ThreadPoolExecutor(1) as pool, patch.object(flow, "_open", side_effect=launch),
              patch.object(flow, "_WAIT", 2), redirect_stdout(output), redirect_stderr(output)):
            try:
                if denied:
                    with self.assertRaisesRegex(Problem, "denied") as caught:
                        flow.ask(self.build, provider=provider, picker_url=picker)
                    self.assertNotIn("synthetic", str(caught.exception))
                else:
                    actual = flow.ask(self.build, provider=provider, picker_url=picker)
                    self.assertEqual(actual, ("4/synthetic+code", self.redirect_uri))
            finally:
                self.visitor.result()
        self.assertEqual(output.getvalue(), "")
        with self.assertRaises(OSError):
            socket.create_connection(("127.0.0.1", self.port), timeout=0.5).close()

    def test_only_one_bound_launch_and_callback(self):
        def visit(start):
            self.request(self.query)
            self.request(start, [])
            self.request(start, ["localhost"])
            self.request(start, [self.host, self.host])
            self.request(start, method="POST")
            self.request(start + "?url=evil")
            self.request(start, status=302)
            self.request(start)
            self.request(self.query, ["evil.invalid"])
            for invalid in [self.query.replace(self.state, "wrong"), "/" + self.query,
                            "/callback" + self.query[1:], self.query + "&code=another",
                            self.query + "&%73tate=wrong", self.query + "&scope=another",
                            self.query + "&error=denied", self.query + "&iss=https://evil.invalid",
                            self.query + "&x=%FF", self.query + "&x=%2Z", "/?code=missingstate",
                            "/?state=" + self.state + "&code=%0a"]:
                self.request(invalid)
            self.request(self.query, status=200)

        self.run_flow(visit)
        state = self.state
        self.run_flow(visit)
        self.assertNotEqual(state, self.state)

    def test_github_uses_its_own_endpoint(self):
        def visit(start):
            self.request(start, status=302)
            self.request(self.query, status=200)
        self.run_flow(visit, provider="github")
        with self.assertRaises(Problem), patch.object(flow, "_open") as launch:
            flow.ask(self.build)
        launch.assert_not_called()

    def test_picker_redirect_is_local_and_only_after_validated_success(self):
        picker = "http://127.0.0.1:49153/choose/" + "p" * 43
        def visit(start):
            self.request(start, status=302)
            self.request(self.query.replace(self.state, "wrong"))
            self.request(self.query, status=303)
        self.run_flow(visit, picker=picker)
        with patch.object(flow, "_open") as launch:
            for value in (picker.replace("127.0.0.1", "localhost"), picker + "?code=bad",
                          picker.replace("49153", "65536"), picker.replace("49153", "80")):
                with self.assertRaises(Problem):
                    flow.ask(self.build, picker_url=value)
            launch.assert_not_called()

    def test_denial_never_reflected(self):
        def visit(start):
            self.request(start, status=302)
            self.request("/?state=" + self.state + "&error=access_denied&error_description=synthetic",
                         status=200)
        self.run_flow(visit, denied=True)

    def test_slow_trickle_cannot_extend_deadline(self):
        def trickle(url):
            with socket.create_connection(("127.0.0.1", urlsplit(url).port), timeout=1) as conn:
                for _ in range(50):
                    try:
                        conn.sendall(b"x")
                    except OSError:
                        return
                    time.sleep(0.03)

        with (ThreadPoolExecutor(1) as pool, patch.object(flow, "_open", lambda url: pool.submit(trickle, url)),
              patch.object(flow, "_WAIT", 0.18)):
            started = time.monotonic()
            with self.assertRaisesRegex(Problem, "timed out"):
                flow.ask(self.build)
            self.assertLess(time.monotonic() - started, 1)

    def test_destination_must_be_bound_and_free_of_secrets(self):
        def malformed(redirect, state):
            return self.build(redirect, state) + suffix

        with patch.object(flow, "_open") as launch:
            for suffix in ["&state=duplicate", "&redirect_uri=other", "&client_secret=synthetic",
                           "&code_verifier=synthetic", "&refresh_token=synthetic", "&access_token=synthetic"]:
                with self.assertRaises(Problem):
                    flow.ask(malformed)
            with self.assertRaises(Problem):
                flow.ask(lambda _, state: self.build("https://evil.invalid/", state))
            launch.assert_not_called()

    def test_unsafe_location_or_no_browser(self):
        with patch.object(flow, "_open") as launch:
            for url in ["https://accounts.google.com.evil.invalid/o/oauth2/v2/auth?x=y",
                        "http://accounts.google.com/o/oauth2/v2/auth?x=y",
                        "https://accounts.google.com/o/oauth2/v2/auth?x=y\r\nX-Bad: 1"]:
                with self.assertRaises(Problem):
                    flow.ask(lambda *_: url)
            launch.assert_not_called()
        for platform, program in [("darwin", "/usr/bin/open"), ("linux", "/usr/bin/xdg-open")]:
            with (patch.dict(os.environ, {"BROWSER": "evil-command"}), patch.object(flow.subprocess, "run",
                  side_effect=OSError("synthetic")) as run, patch.object(flow.sys, "platform", platform)):
                with self.assertRaises(Problem) as caught:
                    flow.ask(self.build)
            self.assertNotIn("synthetic", str(caught.exception))
            self.assertEqual(run.call_args.args[0][0], program)
            self.assertNotIn(self.state, repr(run.call_args.args))
            self.assertNotIn("BROWSER", run.call_args.kwargs["env"])

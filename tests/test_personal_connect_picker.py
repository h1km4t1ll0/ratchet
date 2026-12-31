"""One-use collection choice using local sockets and synthetic names only."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stderr, redirect_stdout
import http.client
from io import StringIO
import re
import socket
from time import monotonic, sleep
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import urlsplit

from runtime.personal import connect_picker as flow
from runtime.personal.client import Problem


class CollectionPicker(TestCase):
    def request(self, method="GET", body="", *, route=None, extra=(), status=400, exclude=()):
        headers = [("Host", self.host)]
        if method == "POST":
            headers.extend([("Origin", self.origin), ("Content-Type", "application/x-www-form-urlencoded"),
                            ("Content-Length", str(len(body)))])
        with closing(http.client.HTTPConnection("127.0.0.1", self.port, timeout=1)) as conn:
            conn.putrequest(method, route or self.route, skip_host=True)
            for name, value in headers:
                if name not in exclude:
                    conn.putheader(name, value)
            for name, value in extra:
                conn.putheader(name, value)
            conn.endheaders(body.encode("ascii"))
            response = conn.getresponse()
            page = response.read().decode()
            self.assertEqual(response.status, status)
            self.assertEqual(response.getheader("Connection"), "close")
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertIsNone(response.getheader("Set-Cookie"))
            form = method == "GET" and status == 200
            self.assertEqual(response.getheader("Referrer-Policy"), "same-origin" if form else "no-referrer")
            policy = response.getheader("Content-Security-Policy")
            for rule in ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'",
                         "script-src 'none'", "form-action 'self'" if form else "form-action 'none'"]:
                self.assertIn(rule, policy)
            self.assertNotIn("<script", page)
            if not form:
                self.assertNotIn("Synthetic", page)
                self.assertNotIn(self.route, page)
            return page

    def choose(self, visit, expected):
        output = StringIO()
        with (ThreadPoolExecutor(1) as pool, flow.Picker() as picker, patch.object(flow, "_WAIT", 3),
              redirect_stdout(output), redirect_stderr(output)):
            self.assertRegex(picker.url, r"^http://127\.0\.0\.1:[0-9]+/choose/[A-Za-z0-9_-]{43}$")
            local = urlsplit(picker.url)
            self.host, self.port, self.route = local.netloc, local.port, local.path
            self.origin = "http://" + self.host
            reply = pool.submit(picker.choose, "drive", ["Synthetic <script>&\"'", "Synthetic 東京"])
            visit()
            self.assertEqual(reply.result(timeout=1), expected)
            with self.assertRaises(Problem):
                picker.choose("drive", ["Synthetic"])
        self.assertEqual(output.getvalue(), "")
        with self.assertRaises(OSError):
            socket.create_connection(("127.0.0.1", self.port), timeout=0.5).close()

    def form(self):
        page = self.request(status=200)
        self.assertIn("Synthetic &lt;script&gt;&amp;&quot;&#x27;", page)
        self.assertIn("Synthetic 東京", page)
        self.assertIn('method="post"', page)
        self.assertIn("first 100", page)
        self.assertNotIn("checked", page)
        self.assertEqual(re.findall(r'name="choice" value="([0-9]+)"', page), ["0", "1"])
        nonce = re.search(r'name="nonce" value="([A-Za-z0-9_-]{43})"', page)[1]
        self.assertNotIn(nonce, self.route)
        return "nonce=" + nonce

    def test_only_exact_one_use_path_and_valid_form(self):
        def visit():
            self.request(route="/")
            self.request(route=self.route + "?leak")
            self.request(extra=[("Host", self.host)])
            self.request(extra=[("Host", "localhost")], exclude=["Host"])
            self.request("POST", "action=cancel")
            start = self.form()
            self.request()
            valid = start + "&choice=1&action=review"
            for body in ["nonce=wrong&choice=1&action=review", start + "&action=review",
                         valid + "&choice=0", valid + "&action=cancel", valid + "&extra=secret",
                         valid.replace("choice=1", "choice=2"), valid.replace("choice=1", "choice=-1"),
                         valid.replace("choice=1", "choice=01")]:
                self.request("POST", body)
            for name in ["Host", "Origin", "Content-Type", "Content-Length"]:
                self.request("POST", valid, exclude=[name])
            for name, value in [("Origin", "null"), ("Origin", "https://example.invalid"),
                                ("Content-Type", "text/plain"), ("Host", "evil.invalid"),
                                ("Content-Length", "99999999")]:
                self.request("POST", valid, exclude=[name], extra=[(name, value)])
            for name, value in [("Content-Length", str(len(valid))), ("Origin", self.origin),
                                ("Transfer-Encoding", "chunked"), ("Expect", "100-continue")]:
                self.request("POST", valid, extra=[(name, value)])
            page = self.request("POST", valid, status=200)
            self.assertIn("terminal", page)
            self.assertNotIn(start[6:], page)
        self.choose(visit, 1)

    def test_cancel_with_or_without_selection_and_zero_index(self):
        for suffix, result in [("&action=cancel", None), ("&choice=1&action=cancel", None),
                               ("&choice=0&action=review", 0)]:
            self.choose(lambda: self.request("POST", self.form() + suffix, status=200), result)

    def test_full_page_and_last_result(self):
        with ThreadPoolExecutor(1) as pool, flow.Picker() as picker, patch.object(flow, "_WAIT", 3):
            local = urlsplit(picker.url)
            self.host, self.port, self.route = local.netloc, local.port, local.path
            self.origin = "http://" + self.host
            reply = pool.submit(picker.choose, "github", ["x" * 800] * 100)
            page = self.request(status=200)
            self.assertEqual(page.count('name="choice"'), 100)
            nonce = re.search(r'name="nonce" value="([A-Za-z0-9_-]{43})"', page)[1]
            self.request("POST", f"nonce={nonce}&choice=99&action=review", status=200)
            self.assertEqual(reply.result(timeout=1), 99)

    def test_invalid_options(self):
        for service, labels in [("drive", []), ("mail", ["x"]), ("calendar", ["x"] * 101),
                                ("calendar", ["x" * 801]), ("drive", ["\ud800"])]:
            with flow.Picker() as picker, self.assertRaises(Problem):
                picker.choose(service, labels)

    def test_provider_failure_has_a_fixed_browser_message(self):
        with ThreadPoolExecutor(1) as pool:
            with self.assertRaises(Problem), flow.Picker() as picker:
                local = urlsplit(picker.url)
                self.host, self.port, self.route = local.netloc, local.port, local.path
                self.origin = "http://" + self.host
                waiting = pool.submit(self.request)
                raise Problem("Synthetic failure")
            self.assertIn("Return to the Ratchet terminal", waiting.result(timeout=1))

    def test_slow_trickle_cannot_extend_deadline(self):
        with flow.Picker() as picker, patch.object(flow, "_WAIT", 0.15):
            def trickle():
                with socket.create_connection(("127.0.0.1", urlsplit(picker.url).port), timeout=1) as conn:
                    for _ in range(50):
                        try:
                            conn.sendall(b"x")
                        except OSError:
                            return
                        sleep(0.03)
            with ThreadPoolExecutor(1) as pool:
                stream = pool.submit(trickle)
                start = monotonic()
                with self.assertRaisesRegex(Problem, "timed out"):
                    picker.choose("calendar", ["Synthetic"])
                self.assertLess(monotonic() - start, 1)
                stream.result()

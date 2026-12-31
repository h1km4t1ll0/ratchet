"""The local viewer reads only the latest authenticated Chromium frame."""

import base64
import http.client
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
import browser_view


JPEG = b"\xff\xd8\xffframe\xff\xd9"
LINE = b"RATCHET_FRAME " + base64.b64encode(JPEG) + b"\n"


class Viewer(unittest.TestCase):
    def setUp(self):
        self.viewer = browser_view.View(interactive=True)
        self.addCleanup(self.viewer.close)
        url = urlsplit(self.viewer.url)
        self.assertEqual((url.hostname, url.path), ("127.0.0.1", "/"))
        self.assertRegex(url.fragment, "^[a-f0-9]{64}$")
        self.port = url.port
        self.auth = {"Authorization": "Bearer " + url.fragment}

    def request(self, path="/frame", method="GET", port=None, **headers):
        conn = http.client.HTTPConnection("127.0.0.1", port or self.port, timeout=3)
        try:
            conn.request(method, path, headers=headers)
            reply = conn.getresponse()
            return reply.status, reply.read(), reply.headers
        finally:
            conn.close()

    def test_latest_frame_expires_and_disappears_on_disconnect(self):
        self.assertEqual(self.request(**self.auth)[:2], (204, b""))
        with patch.object(browser_view, "monotonic", return_value=8.5):
            self.viewer.receive(LINE)
        with patch.object(browser_view, "monotonic", return_value=9):
            status, body, headers = self.request(**self.auth)
            self.assertEqual((status, body), (200, JPEG))
            self.assertEqual(headers["X-Frame-Age-Ms"], "500")
            self.assertEqual(headers["Content-Type"], "image/jpeg")
            self.assertEqual(headers["Cache-Control"], "no-store")
        with patch.object(browser_view, "monotonic", return_value=13):
            self.assertEqual(self.request(**self.auth)[:2], (204, b""))
        self.viewer.receive(LINE)
        self.viewer.consume(io.BytesIO())
        self.assertEqual(self.request(**self.auth)[:2], (204, b""))

    def test_only_fresh_frames_report_the_current_control_state(self):
        def control():
            return self.request(**self.auth)[2].get("X-Browser-Control")

        self.viewer.set_local(False)
        self.assertIsNone(control())
        with patch.object(browser_view, "monotonic", return_value=8):
            self.viewer.receive(LINE)
            self.assertEqual(control(), "hex")
            self.viewer.set_local(True)
            self.assertEqual(control(), "local")
            self.viewer.set_local(False)
            self.assertEqual(control(), "hex")
        with patch.object(browser_view, "monotonic", return_value=12):
            self.assertIsNone(control())

    def test_redirected_streams_never_offer_terminal_commands(self):
        with browser_view.View(interactive=False) as other:
            port = urlsplit(other.url).port
            auth = {"Authorization": "Bearer " + other.key}
            other.receive(LINE)
            other.set_local(False)
            self.assertEqual(self.request(port=port, **auth)[2]["X-Browser-Control"], "unattended")
            other.set_local(True)
            self.assertEqual(self.request(port=port, **auth)[2]["X-Browser-Control"], "paused")

    def test_only_the_local_viewer_can_read_the_frame(self):
        self.viewer.set_local(True)
        self.viewer.receive(LINE)
        with browser_view.View() as other:
            wrong = "Bearer " + urlsplit(other.url).fragment
        for headers in ({}, {"Authorization": wrong}, {"Authorization": "Bearer é"},
                        dict(self.auth, Host="example.org"),
                        dict(self.auth, Origin="https://example.org"),
                        {**self.auth, "Sec-Fetch-Site": "cross-site"}):
            status, body, response = self.request(**headers)
            self.assertEqual(status, 403)
            self.assertNotIn("X-Browser-Control", response)
            self.assertFalse(body)
        self.assertEqual(self.request("/frame?token=test", **self.auth)[0], 404)
        self.assertEqual(self.request("/action", "POST", **self.auth)[0], 405)

    def test_invalid_or_partial_frame_never_replaces_the_view(self):
        for line in (b"warning\n", LINE[:-1], b"RATCHET_FRAME !!!\n", b"RATCHET_FRAME YWJj\n",
                     b"RATCHET_FRAME " + b"a" * 524288 + b"\n"):
            self.viewer.receive(line)
        self.assertEqual(self.request(**self.auth)[:2], (204, b""))

    def test_assets_and_logs_never_embed_credentials(self):
        self.viewer.set_local(True)
        self.viewer.receive(LINE)
        with patch.object(sys, "stderr", new=io.StringIO()) as logs:
            for path in ("/", "/view.js", "/view.css"):
                status, body, headers = self.request(path)
                self.assertEqual(status, 200)
                self.assertTrue(body)
                self.assertNotIn(urlsplit(self.viewer.url).fragment.encode(), body)
                self.assertEqual(headers["Referrer-Policy"], "no-referrer")
                self.assertNotIn("X-Browser-Control", headers)
                self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
            self.assertEqual(self.request("/../browser.mjs")[0], 404)
            self.assertEqual(logs.getvalue(), "")


if __name__ == "__main__":
    unittest.main()

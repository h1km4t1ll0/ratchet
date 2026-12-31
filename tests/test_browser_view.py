"""The local viewer reads only the latest authenticated Chromium frame."""

import base64
import http.client
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
import browser_view


JPEG = b"\xff\xd8\xffframe\xff\xd9"
LINE = b"RATCHET_FRAME " + base64.b64encode(JPEG) + b"\n"


class TimedViewer(unittest.TestCase):
    """Drive the full frame handler with memory streams and controlled clocks."""

    def setUp(self):
        with patch.object(browser_view, "ThreadingHTTPServer"), patch.object(browser_view, "Thread"):
            self.viewer = browser_view.View(interactive=True)
        self.viewer.server.server_port = 12345
        self.addCleanup(self.viewer.close)
        wall = patch("time.time_ns", return_value=1_000_000_000)
        ticks = patch("time.monotonic_ns", return_value=1_000_000_000)
        self.wall = wall.start()
        self.ticks = ticks.start()
        self.addCleanup(wall.stop)
        self.addCleanup(ticks.stop)

    def frame(self):
        sock = Mock()
        raw = io.BytesIO()
        sock.makefile.return_value = io.BytesIO((
            "GET /frame HTTP/1.1\r\nHost: 127.0.0.1:12345\r\n"
            f"Authorization: Bearer {self.viewer.key}\r\n\r\n"
        ).encode("ascii"))
        sock.sendall.side_effect = raw.write
        browser_view.Handler(sock, ("127.0.0.1", 1), self.viewer.server)
        sock.makefile.return_value = io.BytesIO(raw.getvalue())
        response = http.client.HTTPResponse(sock)
        response.begin()
        return (response.status, response.read(), response.getheader("X-Browser-Control"),
                response.getheader("X-Browser-Remaining-Ms"))

    def assertEmpty(self):
        self.assertEqual(self.frame(), (204, b"", None, None))

    def test_share_and_takeover_require_a_new_frame(self):
        self.viewer.set_local(True)
        self.viewer.receive(LINE)
        self.assertEqual(self.frame(), (200, JPEG, "local", None))
        self.viewer.set_local(False, 61_000)
        self.assertEmpty()
        self.viewer.receive(LINE)
        self.assertEqual(self.frame(), (200, JPEG, "shared", "60000"))
        self.viewer.set_local(True)
        self.assertEmpty()
        self.viewer.receive(LINE)
        self.assertEqual(self.frame(), (200, JPEG, "local", None))

    def test_expiry_discards_cached_image_even_before_terminal_tick(self):
        self.viewer.set_local(False, 2000)
        self.viewer.receive(LINE)
        self.ticks.return_value += 1_000_000_000
        self.assertEmpty()
        self.assertEqual(self.viewer._control_status(), ("expired", None))
        self.viewer.set_local(True)
        self.assertEmpty()

    def test_takeover_and_new_share_during_decode_drop_old_image(self):
        self.viewer.set_local(False, 61_000)
        decode = base64.b64decode

        def transition(*args, **kwargs):
            self.viewer.set_local(True)
            self.viewer.set_local(False, 61_000)
            return decode(*args, **kwargs)

        with patch.object(base64, "b64decode", side_effect=transition):
            self.viewer.receive(LINE)
        self.assertEmpty()

    def test_line_started_before_share_is_discarded(self):
        self.viewer.set_local(True)

        def lines():
            self.viewer.set_local(False, 61_000)
            yield LINE
            self.assertEmpty()
            yield LINE
            self.assertEqual(self.frame(), (200, JPEG, "shared", "60000"))
            yield b""

        stream = Mock()
        stream.readline.side_effect = lines()
        self.viewer.consume(stream)
        self.assertEmpty()

    def test_sleep_cannot_keep_a_grant_frame_fresh(self):
        self.viewer.set_local(False, 61_000)
        self.viewer.receive(LINE)
        self.wall.return_value += 4_000_000_000
        self.assertEmpty()
        self.viewer.receive(LINE)
        self.assertEqual(self.frame(), (200, JPEG, "shared", "56000"))

    def test_missing_deadline_cannot_turn_a_profile_into_an_untimed_preview(self):
        self.viewer.set_local(False, 61_000)
        self.viewer.set_local(True)
        self.viewer.receive(LINE)
        self.viewer.set_local(False)
        self.assertEmpty()
        self.assertEqual(self.viewer._control_status(), ("expired", None))

    def test_shutdown_disarms_inflight_handlers_and_late_adapter_frames(self):
        self.viewer.set_local(False, 61_000)
        self.viewer.receive(LINE)
        self.viewer.server.shutdown.side_effect = self.assertEmpty
        self.viewer.close()
        self.viewer.receive(LINE)
        self.assertEmpty()

    def test_untimed_preview_keeps_the_current_image(self):
        self.viewer.set_local(False)
        self.viewer.receive(LINE)
        self.viewer.set_local(True)
        self.assertEqual(self.frame(), (200, JPEG, "local", None))
        self.viewer.set_local(False)
        self.assertEqual(self.frame(), (200, JPEG, "hex", None))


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

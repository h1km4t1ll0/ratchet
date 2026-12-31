"""Loopback-only monitor for the browser adapter. No input or history API."""

import base64
import binascii
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import secrets
from threading import Lock, Thread
import time
from time import monotonic


_ASSETS = {
    "/": ("view.html", "text/html"),
    "/view.js": ("view.js", "text/javascript"),
    "/view.css": ("view.css", "text/css"),
}
_PREFIX = b"RATCHET_FRAME "
_LIMIT = 524288


class Handler(BaseHTTPRequestHandler):
    timeout = 4

    def log_message(self, *_):
        pass

    def send_error(self, code, *_):
        self.reply(405 if code == 501 else code)

    def reply(self, status, body=b"", mime="text/plain", age=None, control=None, remaining=None):
        self.send_response(status)
        if status != 204:
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
        if age is not None:
            self.send_header("X-Frame-Age-Ms", str(age))
            if control is not None:
                self.send_header("X-Browser-Control", control)
            if remaining is not None:
                self.send_header("X-Browser-Remaining-Ms", str(remaining))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; "
                         "base-uri 'none'; form-action 'none'")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_GET(self):
        host = f"127.0.0.1:{self.server.server_port}"
        if (self.headers.get_all("Host") != [host]
                or self.headers.get_all("Origin") not in (None, ["http://" + host])
                or self.headers.get("Sec-Fetch-Site", "none") not in ("none", "same-origin")):
            return self.reply(403)
        if self.path in _ASSETS:
            name, mime = _ASSETS[self.path]
            return self.reply(200, Path(__file__).with_name(name).read_bytes(), mime + "; charset=utf-8")
        if self.path != "/frame":
            return self.reply(404)
        auth = self.headers.get_all("Authorization", [])
        view = self.server.view
        if (len(auth) != 1 or not auth[0].isascii()
                or not secrets.compare_digest(auth[0], "Bearer " + view.key)):
            return self.reply(403)
        with view.lock:
            # Checking the deadline can invalidate the cached frame.
            control, remaining = view._control_status()
            frame = view.latest
            age = int((monotonic() - frame[0]) * 1000) if frame else -1
            if frame and frame[2] is not None:
                # The host monotonic clock can stop while the laptop sleeps.
                wall_age = (time.time_ns() - frame[2]) // 1_000_000
                age = max(age, wall_age) if min(age, wall_age) >= 0 else -1
            if not 0 <= age < 4000:
                view.latest = None
                frame = None
        if frame is None:
            return self.reply(204)
        self.reply(200, frame[1], "image/jpeg", age, control, remaining)


class View:
    def __init__(self, interactive=False):
        self.interactive = interactive
        self.control = None
        self.grant = None
        self._generation = 0
        self._closed = False
        self.latest = None
        self.lock = Lock()
        self.key = secrets.token_hex(32)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.view = self
        self.url = f"http://127.0.0.1:{self.server.server_port}/#{self.key}"
        Thread(target=self.server.serve_forever, args=(0.1,), daemon=True).start()

    def _discard_frames(self):
        # Called with the lock held. A pipe read or decode may still be in flight.
        self._generation += 1
        self.latest = None

    def set_local(self, paused, expires_at=None):
        with self.lock:
            # Only timed profiles advance the generation. Never fall back to
            # an untimed label if a later release omits the deadline.
            timed = self.interactive and not paused and (expires_at is not None or self._generation != 0)
            if timed or self.control in ("shared", "expired"):
                self._discard_frames()
            self.grant = None
            if timed:
                now = time.time_ns() // 1_000_000
                self.control = "expired"
                if type(expires_at) is int and 0 < expires_at - now <= 300_000:
                    self.control = "shared"
                    cutoff = time.monotonic_ns() // 1_000_000 + expires_at - now
                    self.grant = (now, expires_at, cutoff)
            elif self.interactive:
                self.control = "local" if paused else "hex"
            else:
                self.control = "paused" if paused else "unattended"

    def _control_status(self):
        # Under the frame lock. Only the local controller can start a countdown.
        if self.grant is None:
            return self.control, None
        previous, deadline, cutoff = self.grant
        now = time.time_ns() // 1_000_000
        remaining = min(deadline - now, cutoff - time.monotonic_ns() // 1_000_000)
        if now < previous or remaining <= 0:
            self._discard_frames()
            self.grant = None
            self.control = "expired"
            return self.control, None
        self.grant = (now, deadline, cutoff)
        return "shared", remaining

    def receive(self, line, generation=None):
        if generation is None:
            with self.lock:
                generation = self._generation
        if len(line) > _LIMIT or not line.startswith(_PREFIX) or not line.endswith(b"\n"):
            return
        stamp = monotonic()
        wall = time.time_ns() if generation else None
        encoded = line[len(_PREFIX):-1]
        try:
            jpeg = base64.b64decode(encoded, validate=True)
        except binascii.Error:
            return
        if jpeg.startswith(b"\xff\xd8\xff") and jpeg.endswith(b"\xff\xd9") and base64.b64encode(jpeg) == encoded:
            with self.lock:
                if not self._closed and generation == self._generation:
                    self.latest = (stamp, jpeg, wall)

    def consume(self, stream):
        # Ignore untrusted diagnostics and discard an oversized line in full.
        try:
            while True:
                with self.lock:
                    generation = self._generation
                line = stream.readline(_LIMIT + 1)
                if not line:
                    break
                if len(line) <= _LIMIT:
                    self.receive(line, generation)
                while line and not line.endswith(b"\n"):
                    line = stream.readline(_LIMIT + 1)
        finally:
            with self.lock:
                self.latest = None

    def close(self):
        # A handler may already be awaiting its request while shutdown waits.
        with self.lock:
            self._closed = True
            self.latest = None
        self.server.shutdown()
        self.server.server_close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

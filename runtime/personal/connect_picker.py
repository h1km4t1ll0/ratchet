"""One local, short-lived collection choice. No credentials, storage or sync authority."""

from html import escape
import re
import secrets
import socket
from time import monotonic

from .client import Problem
from .sources import _text


_WAIT = 180
_SOURCES = {"calendar": "Google calendar", "drive": "Drive folder", "github": "GitHub repository"}
_STYLE = """
* { box-sizing: border-box }
body { margin: 0; background: #f7f4ed; color: #292520; font: 1rem/1.5 system-ui, sans-serif }
main { width: min(100% - 2rem, 35rem); margin: clamp(1rem, 6vh, 5rem) auto }
strong { color: #9c3d0c; font-size: .9rem; letter-spacing: .04em }
h1 { margin: .7rem 0; font-size: clamp(1.6rem, 5vw, 2rem); line-height: 1.2; letter-spacing: -.03em }
p { color: #5b544a; margin: .7rem 0 1.2rem }
section { max-height: 44vh; overflow-y: auto; border: 1px solid #c9c1b6; border-radius: .9rem;
          background: #fffefa; overscroll-behavior: contain }
label { display: flex; padding: 1rem; gap: .75rem; align-items: center; cursor: pointer }
label + label { border-top: 1px solid #dfdbd3 }
label:hover, label:focus-within { background: #fdebd8 }
input { flex: none; width: 1.2rem; height: 1.2rem; margin: 0; accent-color: #b7460c }
bdi { overflow-wrap: anywhere }
footer { margin-top: 1.2rem; display: flex; flex-wrap: wrap; gap: .65rem }
button { padding: .8rem 1rem; cursor: pointer; border: 1px solid #998e81; border-radius: .75rem;
         color: inherit; background: transparent; font: inherit; font-weight: 600 }
button:first-child { flex: 1 auto; background: #fe8a44; border-color: #d26422; color: #231b14 }
button:hover { border-color: #292520 }
:focus-visible { outline: 3px solid #85330b; outline-offset: 3px }
"""


def _form(service, labels, nonce):
    if service not in _SOURCES or not 1 <= len(labels) <= 100:
        raise Problem("No valid collection selection. Use manual sync setup.")
    rows = "".join(
        f'<label><input type="radio" name="choice" value="{index}" required>'
        f'<bdi>{escape(_text(value, 800))}</bdi></label>' for index, value in enumerate(labels))
    return f"""
<h1 id="title">Choose a {_SOURCES[service]}</h1>
<p>Showing up to the first 100 results. Choosing one here never saves your setup or enables sync.
Review your choice in the terminal next.</p>
<form method="post" autocomplete="off">
<input type="hidden" name="nonce" value="{nonce}">
<section role="radiogroup" aria-labelledby="title">{rows}</section>
<footer><button name="action" value="review">Review in terminal</button>
<button name="action" value="cancel" formnovalidate>Cancel</button></footer>
</form>"""


def _send(conn, content, *, form=False, error=False):
    style_id = secrets.token_urlsafe(16)
    page = (f'<!doctype html><html lang="en"><meta charset="utf-8">'
            f'<meta name="viewport" content="width=device-width, initial-scale=1">'
            f'<title>Ratchet · Account sync</title><style nonce="{style_id}">{_STYLE}</style>'
            f'<main><strong>Ratchet · Account sync</strong>{content}</main></html>').encode()
    # no-referrer on a native HTML form would cause browsers to send Origin: null.
    headers = [
        "HTTP/1.1 400 Bad Request" if error else "HTTP/1.1 200 OK",
        "Connection: close", "Content-Type: text/html; charset=utf-8", f"Content-Length: {len(page)}",
        "Cache-Control: no-store", "X-Content-Type-Options: nosniff", "X-Frame-Options: DENY",
        "Cross-Origin-Resource-Policy: same-origin", "Cross-Origin-Opener-Policy: same-origin",
        "Referrer-Policy: same-origin" if form else "Referrer-Policy: no-referrer",
        "Content-Security-Policy: default-src 'none'; script-src 'none'; base-uri 'none'; "
        f"frame-ancestors 'none'; style-src 'nonce-{style_id}'; "
        + ("form-action 'self'" if form else "form-action 'none'"),
    ]
    conn.sendall(("\r\n".join(headers) + "\r\n\r\n").encode("ascii") + page)


def _request(conn, host, route, deadline):
    """Accept just one bounded HTTP/1.1 message. No chunking, upgrades or continuation lines."""
    until = min(deadline, monotonic() + 2)

    def read():
        remaining = until - monotonic()
        if remaining <= 0:
            raise TimeoutError
        conn.settimeout(remaining)
        chunk = conn.recv(4096)
        if not chunk:
            raise ConnectionError
        return chunk

    raw = bytearray()
    while b"\r\n\r\n" not in raw and len(raw) < 16384:
        raw.extend(read())
    head, sep, body = raw.partition(b"\r\n\r\n")
    if not sep or len(head) > 16384:
        return None
    line, *fields = head.decode("latin-1").split("\r\n")
    method, _, target = line.partition(" ")
    if method not in ("GET", "POST") or target != route + " HTTP/1.1":
        return None
    headers = {}
    for field in fields:
        name, sep, value = field.partition(":")
        name = name.lower()
        if (not sep or not re.fullmatch(r"[a-z0-9_-]+", name) or name in headers
                or re.search(r"[\x00-\x08\x0a-\x1f\x7f]", value)):
            return None
        headers[name] = value.strip(" \t")
    if headers.get("host") != host or headers.keys() & {"expect", "transfer-encoding", "upgrade"}:
        return None
    size = headers.get("content-length")
    if method == "GET":
        return b"" if size is None and not body else None
    if (headers.get("origin") != "http://" + host
            or headers.get("content-type") != "application/x-www-form-urlencoded"
            or not size or not re.fullmatch("[1-9][0-9]?", size)):
        return None
    while len(body) < int(size):
        body.extend(read())
    return bytes(body) if len(body) == int(size) else None


def _selection(body, nonce, count):
    # The form uses only ASCII, URL-safe values in document order.
    result = re.fullmatch(rb"nonce=([A-Za-z0-9_-]{43})(?:&choice=(0|[1-9][0-9]?))?&action=(cancel|review)", body)
    if (not result or not secrets.compare_digest(result[1], nonce.encode())
            or (result[2] is not None and int(result[2]) >= count)):
        return None
    if result[3] == b"cancel":
        return "cancel"
    return int(result[2]) if result[2] is not None else None


class Picker:
    """Reserve a private redirect target, then serve a single form once labels are ready."""

    def __enter__(self):
        try:
            self._listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            self._listener.bind(("127.0.0.1", 0))
            self._listener.listen(8)
        except OSError:
            if hasattr(self, "_listener"):
                self._listener.close()
            raise Problem("Could not open a local collection picker. Use manual sync setup.") from None
        self._host = f"127.0.0.1:{self._listener.getsockname()[1]}"
        self._route = "/choose/" + secrets.token_urlsafe(32)
        self.url = "http://" + self._host + self._route
        return self

    def __exit__(self, kind, error, trace):
        # The browser may already be waiting while the host exchanges the
        # code or lists the collections. Return a fixed page on failure.
        with self._listener as listener:
            if not isinstance(error, Problem) or listener.fileno() < 0:
                return
            try:
                deadline = monotonic() + 0.4
                listener.settimeout(0.2)
                conn, _ = listener.accept()
                with conn:
                    if _request(conn, self._host, self._route, deadline) == b"":
                        _send(conn, "<h1>Setup paused</h1><p>Return to the Ratchet terminal for details. "
                              "No local connection was saved.</p>", error=True)
            except OSError:
                pass

    def choose(self, service: str, labels: list[str]) -> int | None:
        """Return the chosen zero-based index or None on explicit cancellation."""
        nonce = secrets.token_urlsafe(32)
        page = _form(service, labels, nonce)
        deadline = monotonic() + _WAIT
        try:
            with self._listener as listener:
                while (remaining := deadline - monotonic()) > 0:
                    listener.settimeout(remaining)
                    try:
                        conn, _ = listener.accept()
                    except socket.timeout:
                        break
                    with conn:
                        try:
                            body = _request(conn, self._host, self._route, deadline)
                            remaining = deadline - monotonic()
                            if remaining <= 0:
                                break
                            conn.settimeout(min(remaining, 1))
                            if body == b"" and page is not None:
                                content, page = page, None
                                _send(conn, content, form=True)
                                continue
                            result = _selection(body, nonce, len(labels)) if body and page is None else None
                            if result is None:
                                _send(conn, "<p>Invalid or expired request.</p>", error=True)
                                continue
                        except OSError:
                            continue
                        message = "Selection cancelled" if result == "cancel" else "Review in the terminal"
                        try:
                            _send(conn, f"<h1>{message}</h1><p>Return to the Ratchet terminal. "
                                  "This step saved nothing and did not enable sync.</p>")
                        except OSError:
                            pass  # The submission is final even if the browser closed.
                        return None if result == "cancel" else result
        except OSError:
            raise Problem("Could not receive a local selection. Use manual sync setup.") from None
        raise Problem("Collection selection timed out. Run connect again.")

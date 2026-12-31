"""Receive a single desktop OAuth reply. No request logs or persistent listener."""

import os
import re
import secrets
import socket
import subprocess
import sys
from time import monotonic
from urllib.parse import parse_qsl

from .client import Problem
from .connect_pkce import ENDPOINTS


_WAIT = 180


def _open(local_url):
    # Keep OAuth parameters out of process arguments and ignore shell browser overrides.
    command = "/usr/bin/open" if sys.platform == "darwin" else "/usr/bin/xdg-open"
    env = dict(os.environ, PATH="/usr/bin:/bin")
    env.pop("BROWSER", None)
    try:
        subprocess.run([command, local_url], env=env, timeout=10, check=True,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        raise Problem("Could not open the default browser. Use manual sync setup.") from None


def _target(conn, host, deadline):
    """One bounded origin-form GET per connection, including an absolute header timeout."""
    until = min(deadline, monotonic() + 2)
    raw = bytearray()
    while len(raw) < 16384:
        remaining = until - monotonic()
        if remaining <= 0:
            return None
        conn.settimeout(remaining)
        chunk = conn.recv(4096)
        if not chunk:
            return None
        raw.extend(chunk)
        if b"\r\n\r\n" in raw:
            break
    if len(raw) > 16384 or not raw.endswith(b"\r\n\r\n"):
        return None
    line, *headers = raw[:-4].decode("latin-1").split("\r\n")
    match = re.fullmatch(r"GET (/[!-~]*) HTTP/1\.[01]", line)
    if not match or "#" in line:
        return None
    hosts = []
    for field in headers:
        name, sep, value = field.partition(":")
        if not sep or not re.fullmatch(r"[a-zA-Z0-9_-]+", name) or "\r" in value or "\n" in value:
            return None
        if name.lower() == "host":
            hosts.append(value.strip(" \t"))
        if name.lower() in ("transfer-encoding", "content-length", "expect"):
            return None
    return match[1] if hosts == [host] else None


def _reply(conn, status, message="", location=None):
    nonce = secrets.token_urlsafe(16)
    body = (f'<!doctype html><meta charset="utf-8"><title>Ratchet</title>'
            f'<script nonce="{nonce}">history.replaceState(null,"","/")</script>'
            f'<p>{message}</p>').encode("ascii")
    headers = [
        f"HTTP/1.1 {status}", "Connection: close", "Content-Type: text/html; charset=utf-8",
        f"Content-Length: {len(body)}", "Cache-Control: no-store", "Referrer-Policy: no-referrer",
        "X-Content-Type-Options: nosniff", "Cross-Origin-Resource-Policy: same-origin",
        "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; "
        f"form-action 'none'; script-src 'nonce-{nonce}'",
    ]
    if location:
        headers.append("Location: " + location)
    conn.sendall(("\r\n".join(headers) + "\r\n\r\n").encode("ascii") + body)


def _parameters(query):
    if re.search(r"%(?![0-9a-fA-F]{2})", query):
        return {}
    try:
        pairs = parse_qsl(query, strict_parsing=True, errors="strict", keep_blank_values=True,
                          max_num_fields=16)
    except ValueError:
        return {}
    fields = dict(pairs)
    return fields if len(fields) == len(pairs) else {}


def _destination(url, endpoint, state, redirect_uri):
    if (not isinstance(url, str) or not url.startswith(endpoint + "?") or "#" in url
            or not re.fullmatch(r"[!-~]{1,8192}", url)):
        return False
    fields = _parameters(url.partition("?")[2])
    return (fields.get("state") == state and fields.get("redirect_uri") == redirect_uri
            and not fields.keys() & {"client_secret", "code_verifier", "refresh_token", "access_token"})


def _callback(target, state, issuer):
    if not target or not target.startswith("/?"):
        return None
    fields = _parameters(target[2:])
    supplied = fields.get("state", "")
    if (not supplied.isascii() or not secrets.compare_digest(supplied, state)
            or fields.get("iss", issuer) != issuer or ("code" in fields) == ("error" in fields)):
        return None
    if "error" in fields:
        return ""  # Valid state, provider denied or cancelled.
    code = fields["code"]
    return code if re.fullmatch(r"[!-~]{1,4096}", code) else None


def ask(build_url, *, provider="google", picker_url=None):
    """Build the provider URL from (redirect_uri, state), return (code, redirect_uri)."""
    if provider not in ENDPOINTS:
        raise Problem("Unknown browser sign-in provider.")
    if picker_url is not None:
        match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/choose/[A-Za-z0-9_-]{43}", picker_url)
        if not match or not 1024 <= int(match[1]) <= 65535:
            raise Problem("Invalid local collection picker.")
    endpoint, issuer = ENDPOINTS[provider]
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen(8)
            host = f"127.0.0.1:{listener.getsockname()[1]}"
            redirect_uri = f"http://{host}/"
            state = secrets.token_urlsafe(32)
            start = "/start/" + secrets.token_urlsafe(16)
            url = build_url(redirect_uri, state)
            if not _destination(url, endpoint, state, redirect_uri):
                raise Problem("Invalid browser sign-in destination.")
            deadline = monotonic() + _WAIT
            _open(redirect_uri[:-1] + start)
            started = False
            while (remaining := deadline - monotonic()) > 0:
                listener.settimeout(remaining)
                try:
                    conn, _ = listener.accept()
                except socket.timeout:
                    break
                with conn:
                    try:
                        target = _target(conn, host, deadline)
                        remaining = deadline - monotonic()
                        if remaining <= 0:
                            break
                        conn.settimeout(min(remaining, 1))
                        if not started and target == start:
                            started = True
                            _reply(conn, "302 Found", location=url)
                            continue
                        code = _callback(target, state, issuer) if started else None
                        if code is None:
                            _reply(conn, "400 Bad Request", "Invalid sign-in request.")
                            continue
                    except OSError:
                        continue
                    # A dropped browser connection must never re-arm a consumed callback.
                    try:
                        if code and picker_url:
                            # Only the verified callback receives this one-time local URL.
                            # No OAuth parameters or picker capability enter command arguments.
                            _reply(conn, "303 See Other", location=picker_url)
                        else:
                            _reply(conn, "200 OK", "Return to the Ratchet terminal to finish setup." if code
                                   else "Sign-in cancelled or denied. Return to the Ratchet terminal.")
                    except OSError:
                        pass
                    if not code:
                        raise Problem("Browser sign-in cancelled or denied.")
                    return code, redirect_uri
    except OSError:
        raise Problem("Could not receive browser sign-in on loopback. Use manual sync setup.") from None
    raise Problem("Browser sign-in timed out. Run connect again.")

"""Outbound JSON only. Separate authorities, credentials and response limits."""

import http.client
import json
import re
import ssl
from uuid import UUID


class Disconnected(Exception):
    """Stop this session, without exposing response bodies or credentials."""


class Unavailable(Exception):
    """A missing response does not imply a failed write."""


class Backoff(Exception):
    def __init__(self, seconds):
        self.seconds = seconds


def exchange(connection, path, body, headers, limit):
    # http.client never follows redirects or reads HTTP proxy variables.
    try:
        connection.request("POST", path, json.dumps(body).encode(), {"Content-Type": "application/json", **headers})
        response = connection.getresponse()
        if 300 <= response.status < 400:
            raise Disconnected("Refusing a redirect.")
        if response.status >= 500:
            raise Unavailable()
        raw = response.read(limit + 1)
        if len(raw) > limit:
            raise Unavailable()
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise Unavailable()
        return response.status, parsed, response.getheader("Set-Cookie", "")
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        raise Unavailable() from None
    finally:
        connection.close()


class Telegram:
    def __init__(self, token):
        if not re.fullmatch(r"[1-9][0-9]{0,15}:[A-Za-z0-9_-]{20,128}", token):
            raise Disconnected("Invalid bot token format.")
        self._prefix = "/bot" + token + "/"
        self._tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self._tls.load_default_certs()

    def call(self, method, **body):
        if method not in ("getMe", "getUpdates", "sendMessage", "answerCallbackQuery"):
            raise ValueError("Unsupported bot method")
        conn = http.client.HTTPSConnection("api.telegram.org", timeout=18, context=self._tls)
        status, response, _ = exchange(conn, self._prefix + method, body, {}, 2 * 1024**2)
        if status == 429:
            limits = response.get("parameters")
            wait = limits.get("retry_after") if isinstance(limits, dict) else None
            if type(wait) is int and 1 <= wait <= 120:
                raise Backoff(wait)
            raise Disconnected("Telegram rate limit reached. Try later.")
        if method == "answerCallbackQuery" and status == 400:
            return False  # A callback may expire before its notification.
        if status != 200 or response.get("ok") is not True:
            raise Disconnected("Telegram rejected the request. Check the token, chat and polling access.")
        if "result" not in response:
            raise Unavailable()
        return response["result"]


def _messages(inbox):
    rows = inbox.get("messages") if isinstance(inbox, dict) else None
    if not isinstance(rows, list) or len(rows) > 50:
        raise Disconnected("Invalid inbox.")
    ids = set()
    for row in rows:
        try:
            identifier = row["id"]
            valid = (str(UUID(identifier)) == identifier and identifier not in ids
                     and type(row["created"]) is int and type(row["seen"]) is bool
                     and type(row["vote"]) is int and row["vote"] in (-1, 0, 1))
        except (KeyError, TypeError, AttributeError, ValueError):
            valid = False
        if not valid:
            raise Disconnected("Unexpected inbox entry.")
        ids.add(identifier)
    return rows


class Ratchet:
    def __init__(self, port, tenant, username):
        if (type(port) is not int or not 1 <= port <= 65535 or not re.fullmatch("[a-z0-9_-]{1,32}", tenant)
                or not re.fullmatch("[a-z0-9_-]{2,40}", username)):
            raise Disconnected("Check the local port, tenant and username.")
        self._port = port
        self._owner = {"tenant": tenant, "username": username}
        self._cookie = ""

    def _post(self, op, **args):
        headers = {"X-Ratchet": "1"}
        if op != "login":
            if not self._cookie:
                raise Disconnected("Missing Ratchet session.")
            headers["Cookie"] = self._cookie
        conn = http.client.HTTPConnection("127.0.0.1", self._port, timeout=8)
        status, response, cookie = exchange(conn, "/api", dict(op=op, **args), headers, 12 * 1024**2)
        if status == 400 and args.get("action") == "vote":
            # A simultaneous inbox vote can win the race. Read back the card.
            raise Unavailable()
        if status != 200 or "data" not in response:
            raise Disconnected("Ratchet denied the request. Check the account and session.")
        if op == "login":
            pair = cookie.partition(";")[0]
            if response["data"] is not True or not re.fullmatch("ratchet_session=[a-f0-9]{64}", pair):
                raise Disconnected("Ratchet login failed.")
            self._cookie = pair
        return response["data"]

    def login(self, password):
        self._post("login", **self._owner, password=password)
        self._check_owner()

    def _check_owner(self):
        me = self._post("me")
        if (not isinstance(me, dict) or me.get("authenticated") is not True or me.get("role") not in ("operator", "admin")
                or me.get("radarEnabled") is not True or me.get("inboxAvailable") is not True
                or any(me.get(key) != value for key, value in self._owner.items())):
            raise Disconnected("Ratchet account, role or Radar consent changed.")

    def read(self):
        self._check_owner()
        return _messages(self._post("inbox", action="read", expected=self._owner))

    def vote(self, identifier, value):
        if type(value) is not int or value not in (-1, 1):
            raise ValueError("Invalid rating")
        self._check_owner()
        result = self._post("inbox", action="vote", expected=self._owner, id=identifier, vote=value)
        if not any(row["id"] == identifier and row["vote"] == value for row in _messages(result)):
            raise Unavailable()

    def logout(self):
        if self._cookie:
            try:
                self._post("logout")
            finally:
                self._cookie = ""

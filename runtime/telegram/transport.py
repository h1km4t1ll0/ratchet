"""Outbound JSON only. Separate authorities, credentials and response limits."""

from collections.abc import Callable
import http.client
import json
import re
import ssl
from uuid import UUID

from .reply_text import clean_input, rating_matches


class Disconnected(Exception):
    """Stop this session, without exposing response bodies or credentials."""


class Unavailable(Exception):
    """A missing response does not imply a failed write."""


class Backoff(Exception):
    def __init__(self, seconds):
        self.seconds = seconds


def _unique_object(pairs):
    # Never resolve conflicting sender IDs or receipts by taking the last value.
    result = dict(pairs)
    if len(result) != len(pairs):
        raise Unavailable()
    return result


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
        parsed = json.loads(raw, object_pairs_hook=_unique_object)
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
            # Backoff may repeat a send. A conflicting receipt could mean it already succeeded.
            code = response.get("error_code", 429)
            if (response.get("ok", False) is not False or "result" in response
                    or type(code) is not int or code != 429):
                raise Disconnected("Conflicting Telegram rate limit response.")
            limits = response.get("parameters")
            wait = limits.get("retry_after") if isinstance(limits, dict) else None
            if type(wait) is int and 1 <= wait <= 120:
                raise Backoff(wait)
            raise Disconnected("Telegram rate limit reached. Try later.")
        if method == "answerCallbackQuery" and status == 400:
            return False  # A callback may expire before its notification.
        if status != 200 or response.get("ok") is not True:
            raise Disconnected("Telegram rejected the request. Check the token, chat and polling access.")
        if set(response) != {"ok", "result"}:
            raise Unavailable()
        return response["result"]


def _uuid(value):
    try:
        return isinstance(value, str) and len(value) == 36 and str(UUID(value)) == value
    except ValueError:
        return False


def _messages(inbox):
    rows = inbox.get("messages") if isinstance(inbox, dict) else None
    if not isinstance(rows, list) or len(rows) > 50:
        raise Disconnected("Invalid inbox.")
    ids = set()
    for row in rows:
        try:
            identifier = row["id"]
            valid = (_uuid(identifier) and identifier not in ids and ("item" not in row or _uuid(row["item"]))
                     and type(row["created"]) is int and type(row["seen"]) is bool
                     and type(row["vote"]) is int and row["vote"] in (-1, 0, 1))
        except (KeyError, TypeError):
            valid = False
        if not valid:
            raise Disconnected("Unexpected inbox entry.")
        ids.add(identifier)
    return rows


def _inbox_text(value, limit):
    # Inbox SQL allows line breaks and tabs in existing turns.
    return (isinstance(value, str) and 0 < len(value) <= limit and bool(value.strip())
            and not re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]", value))


def _thread(inbox, identifier):
    rows = _messages(inbox)
    if not _uuid(inbox.get("revision")):
        raise Disconnected("Invalid inbox revision.")
    row = next((entry for entry in rows if entry["id"] == identifier), None)
    if row is not None:
        turns = row.get("replies")
        if not isinstance(turns, list) or len(turns) > 10:
            raise Disconnected("Invalid inbox conversation.")
        for turn in turns:
            if (not isinstance(turn, dict) or set(turn) != {"input", "answer", "created"}
                    or not _inbox_text(turn["input"], 500) or not _inbox_text(turn["answer"], 2000)
                    or type(turn["created"]) is not int or not 0 < turn["created"] < 2**63):
                raise Disconnected("Invalid inbox turn.")
    return inbox["revision"], row


def _delivery(row):
    # Read state, feedback and account context can change independently of the delivery.
    mutable = {"seen", "vote", "opened", "ignored", "replies", "context", "learned"}
    return {key: value for key, value in row.items() if key not in mutable}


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
        if status == 400 and args.get("action") in ("vote", "reply"):
            # A concurrent inbox update can win the race.
            raise Unavailable()
        data = response.get("data")
        if status != 200 or set(response) != {"data"} or (isinstance(data, dict) and "error" in data):
            raise Disconnected("Ratchet denied the request. Check the account and session.")
        if op == "login":
            pair = cookie.partition(";")[0]
            if data is not True or not re.fullmatch("ratchet_session=[a-f0-9]{64}", pair):
                raise Disconnected("Ratchet login failed.")
            self._cookie = pair
        return data

    def login(self, password):
        self._post("login", **self._owner, password=password)
        self._check_owner()

    def _check_owner(self):
        me = self._post("me")
        if (not isinstance(me, dict) or me.get("authenticated") is not True or me.get("role") not in ("operator", "admin")
                or me.get("radarEnabled") is not True or me.get("inboxAvailable") is not True
                or any(me.get(key) != value for key, value in self._owner.items())):
            raise Disconnected("Ratchet account, role or Radar consent changed.")

    def _snapshot(self):
        self._check_owner()
        return self._post("inbox", action="read", expected=self._owner)

    def read(self):
        return _messages(self._snapshot())

    def reply(self, identifier: str, text: str, nonce: str, check: Callable[[dict], None]) -> str | None:
        """Check the delivery at both boundaries. Return None if no turn can be appended."""
        if not _uuid(identifier) or not _uuid(nonce) or not text or clean_input(text) != text:
            raise ValueError("Invalid inbox reply")
        revision, before = _thread(self._snapshot(), identifier)
        if before is None or len(before["replies"]) == 10:
            return None

        # No retry. Inbox omits the nonce from history, so a later matching
        # input alone cannot establish that this particular write succeeded.
        check(before)
        result = self._post("inbox", action="reply", expected=self._owner, id=identifier,
                            input=text, nonce=nonce, revision=revision)
        updated, saved = _thread(result, identifier)
        if updated == revision or not saved or not saved["seen"] or _delivery(saved) != _delivery(before):
            raise Unavailable()
        turns = saved["replies"]
        previous = before["replies"]
        last_created = previous[-1]["created"] if previous else before["created"]
        if (not turns or turns[:-1] != previous or turns[-1]["input"] != text or turns[-1]["created"] < last_created
                or not rating_matches(turns[-1]["answer"], before["vote"], saved["vote"])):
            raise Unavailable()

        current, row = _thread(self._snapshot(), identifier)
        if (current != updated or not row or not row["seen"] or row["replies"] != turns
                or _delivery(row) != _delivery(before) or row["vote"] != saved["vote"]):
            raise Unavailable()
        check(row)
        return turns[-1]["answer"]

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

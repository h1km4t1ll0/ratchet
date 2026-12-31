"""Outbound requests for personal sources. No cookies cross authority boundaries."""

import http.client
import json
import re
import ssl
from uuid import UUID


class Problem(Exception):
    """User-safe error. Never include request credentials or remote bodies."""


class Revoked(Problem):
    """Authentication failed. Require fresh consent before polling again."""


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise Problem("Ambiguous response.")
    return result


def _exchange(conn, method, path, headers, body=None, limit=2 * 1024**2):
    try:
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        if data and len(data) > 131072:
            raise Problem("Request too large. Select fewer events.")
        conn.request(method, path, body=data, headers=headers)
        response = conn.getresponse()
        if response.status == 401:
            raise Revoked("Access expired or was revoked.")
        # A bad local password is a permanent refusal. A database outage can
        # also produce a 400, so only classify Ratchet's known denial here.
        if response.status == 400 and isinstance(body, dict) and body.get("op") == "login":
            error = json.loads(response.read(4096).decode("utf-8"), object_pairs_hook=unique_fields)
            if error == {"error": "Check your login details or try again in five minutes"}:
                raise Revoked("Ratchet login failed.")
        if response.status != 200:
            raise Problem("Request refused. Check the source, permissions and current login.")
        raw = response.read(limit + 1)
        if len(raw) > limit:
            raise Problem("Response too large. Narrow the selection.")
        result = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        if not isinstance(result, dict):
            raise Problem("Unexpected response.")
        return result, response.getheader("Set-Cookie", "").partition(";")[0]
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        raise Problem("No valid response. Check your connection and permissions.") from None
    finally:
        conn.close()


class Remote:
    def __init__(self, service, token):
        if service not in ("calendar", "drive", "github") or not re.fullmatch(r"[A-Za-z0-9._~+/-]{12,4096}={0,2}", token):
            raise Problem("Invalid source or token format.")
        self._service = service
        self._headers = {"Authorization": "Bearer " + token, "User-Agent": "Ratchet-local-preview/1"}
        self._tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self._tls.load_default_certs()
        self.before_read = None

    def get(self, path, **params):
        from urllib.parse import urlencode

        if (self._service == "github" or not path.startswith("/" + self._service + "/v3/")
                or ".." in path or "?" in path or "#" in path):
            raise Problem("Unexpected Google source.")
        if self.before_read:
            self.before_read()
        conn = http.client.HTTPSConnection("www.googleapis.com", timeout=15, context=self._tls)
        data, _ = _exchange(conn, "GET", path + "?" + urlencode(params), self._headers)
        if "error" in data:
            raise Problem("Google did not return this selection.")
        return data

    def query(self, document, variables):
        if self._service != "github" or not document.startswith("query ") or "mutation" in document:
            raise Problem("Unexpected GitHub request.")
        if self.before_read:
            self.before_read()
        conn = http.client.HTTPSConnection("api.github.com", timeout=15, context=self._tls)
        data, _ = _exchange(conn, "POST", "/graphql", {**self._headers, "Content-Type": "application/json"},
                            {"query": document, "variables": variables})
        if data.get("errors") or not isinstance(data.get("data"), dict):
            raise Problem("GitHub denied part of this selection.")
        return data["data"]


def _snapshot(data):
    try:
        revision, count = data["revision"], data["calendar"]
        if str(UUID(revision)) == revision and type(count) is int and 0 <= count <= 100:
            return dict(revision=revision, calendar=count)
    except (KeyError, TypeError, AttributeError, ValueError):
        pass
    raise Problem("Invalid calendar receipt.")


class Agenda:
    def __init__(self, port, tenant, username):
        if (type(port) is not int or not 1 <= port <= 65535 or not re.fullmatch("[a-z0-9_-]{1,32}", tenant)
                or not re.fullmatch("[a-z0-9_-]{2,40}", username)):
            raise Problem("Check the local port, tenant and username.")
        self._port = port
        self._owner = {"tenant": tenant, "username": username}
        self._cookie = ""

    def _post(self, op, **args):
        headers = {"Content-Type": "application/json", "X-Ratchet": "1"}
        if op != "login":
            if not self._cookie:
                raise Problem("Missing local session.")
            headers["Cookie"] = self._cookie
        conn = http.client.HTTPConnection("127.0.0.1", self._port, timeout=10)
        result, cookie = _exchange(conn, "POST", "/api", headers, {"op": op, **args}, 4 * 1024**2)
        if op == "login" and "error" in result:
            raise Revoked("Ratchet login failed.")
        if "data" not in result:
            raise Problem("Unexpected Ratchet response.")
        if op == "login":
            if result["data"] is not True or not re.fullmatch("ratchet_session=[a-f0-9]{64}", cookie):
                raise Revoked("Ratchet login failed.")
            self._cookie = cookie
        return result["data"]

    def login(self, password):
        self._post("login", **self._owner, password=password)

    def check_identity(self):
        me = self._post("me")
        if (not isinstance(me, dict) or me.get("authenticated") is not True or me.get("role") not in ("operator", "admin")
                or me.get("agendaAvailable") is not True or any(me.get(k) != v for k, v in self._owner.items())):
            raise Revoked("Account or access changed. Open a fresh preview.")

    def read(self):
        self.check_identity()
        return _snapshot(self._post("agenda", action="read", expected=self._owner))

    def replace(self, before, events):
        ids = set()
        if not 1 <= len(events) <= 100:
            raise Problem("Expected 1 to 100 distinct entries.")
        for event in events:
            if (not isinstance(event, dict) or set(event) != {"title", "id", "start", "end"}
                    or not isinstance(event["title"], str) or not 1 <= len(event["title"]) <= 180
                    or not isinstance(event["id"], str) or not re.fullmatch("[a-f0-9]{32}", event["id"])
                    or event["id"] in ids or type(event["start"]) is not int or type(event["end"]) is not int
                    or not 0 <= event["start"] < event["end"] < 10**14):
                raise Problem("Invalid or repeated calendar entry.")
            ids.add(event["id"])
        if self.read() != before:
            raise Problem("Agenda changed. Open a fresh preview.")
        try:
            after = _snapshot(self._post("agenda", action="calendar", expected=self._owner,
                                         revision=before["revision"], events=events))
            if after["calendar"] != len(events) or after["revision"] == before["revision"]:
                raise Problem()
        except Problem:
            # One attempt only. The server may have committed before a disconnect.
            raise Problem("Could not verify the replacement. Check Calendar in Hex before retrying.") from None

    def logout(self):
        if self._cookie:
            try:
                self._post("logout")
            finally:
                self._cookie = ""

"""Private agenda transport for one bound collection. No bulk calendar writes."""

from contextlib import contextmanager
import hashlib
import json
import re
from uuid import UUID

from .client import Agenda, Problem, Revoked
from .sources import _text, timestamp


SERVICES = ("calendar", "drive", "github")


def digest(*values):
    return hashlib.sha256(json.dumps(values, separators=(",", ":")).encode()).hexdigest()


def uuid(value):
    try:
        return isinstance(value, str) and str(UUID(value)) == value
    except ValueError:
        return False


def config(raw):
    required = {"port", "tenant", "username", "service", "identifier"}
    if (not isinstance(raw, dict) or not required <= raw.keys() <= required | {"interval", "days"}
            or raw["service"] not in SERVICES or not isinstance(raw["tenant"], str)
            or not isinstance(raw["username"], str)):
        raise Problem("Invalid sync configuration.")
    Agenda(raw["port"], raw["tenant"], raw["username"])
    _text(raw["identifier"], 512)
    interval = raw.get("interval", 900)
    if type(interval) is not int or not 300 <= interval <= 86400:
        raise Problem("Set interval to 300–86400 seconds.")
    if raw["service"] == "calendar":
        raw = {"days": 14, **raw}
        if type(raw["days"]) is not int or not 1 <= raw["days"] <= 90:
            raise Problem("Set days to 1–90.")
    elif "days" in raw:
        raise Problem("Only calendars use days.")
    return {**raw, "interval": interval}


def events(source, service, rows):
    items = []
    ids = set()
    for row in rows:
        key = digest(source, _text(row.identifier, 1024))[:32]
        item = {"id": key, "title": _text(row.title)}
        if service == "calendar":
            item.update(start=row.start, end=row.end)
            if type(row.end) is not int or type(row.start) is not int or not row.start < row.end < 10**14:
                raise Problem("Invalid calendar event.")
        else:
            item.update(start=timestamp(row.changed))
        if not 0 <= item["start"] < 10**14 or key in ids or len(ids) >= 100:
            raise Problem("Invalid or oversized source snapshot.")
        ids.add(key)
        items.append(item)
    return sorted(items, key=lambda item: item["id"])


def _receipt(result, service, source):
    if (not isinstance(result, dict) or result.get("service") != service or result.get("source") != source
            or not uuid(result.get("version")) or type(result.get("enabled")) is not bool
            or type(result.get("count")) is not int or not 0 <= result["count"] <= 100
            or "consent" not in result or "checked" not in result
            or result["checked"] is not None and (type(result["checked"]) is not int or result["checked"] < 0)
            or result["consent"] is not None and not uuid(result["consent"])
            or result["consent"] is None and (result["enabled"] or result["count"] or result["checked"] is not None)):
        raise Problem("Invalid sync receipt.")
    return result


class SyncAgenda(Agenda):
    def sync(self, action, source, service, **fields):
        if not re.fullmatch("[a-f0-9]{64}", source) or service not in SERVICES:
            raise Problem("Invalid source.")
        reply = self._post("agenda", action="sync-" + action, expected=self._owner,
                           source=source, service=service, **fields)
        result = _receipt(reply, service, source)
        if action in ("enable", "apply"):
            if not result["enabled"] or result["version"] == fields["version"]:
                raise Problem("Could not verify the new sync version.")
        if action in ("apply", "stop") and result["consent"] != fields["consent"]:
            raise Revoked("Consent changed.")
        if action == "apply" and (result["count"] != len(fields["events"]) or result["checked"] is None):
            raise Problem("Could not verify the stored item count.")
        if action == "stop" and result["enabled"] or action == "remove" and result["consent"] is not None:
            raise Problem("Could not verify that sync stopped.")
        return result


def session(store, cfg):
    from .connect_store import credential
    return authenticated(cfg, credential(store, cfg, "ratchet"))


@contextmanager
def authenticated(cfg, credentials):
    if (set(credentials) != {"password"} or not isinstance(credentials["password"], str)
            or len(credentials["password"]) < 12 or len(credentials["password"].encode()) > 72):
        raise Problem("Invalid local credentials.")
    account = SyncAgenda(cfg["port"], cfg["tenant"], cfg["username"])
    account.login(credentials["password"])
    try:
        account.check_identity()
        yield account
    finally:
        try:
            account.logout()
        except Problem:
            # Never repeat a committed operation due to logout failure.
            import sys
            print("Local logout unconfirmed. Revoke the session in Ratchet.", file=sys.stderr)

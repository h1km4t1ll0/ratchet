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


def _valid_delay(status, seconds):
    if type(seconds) is not int:
        return False
    if status == "blocked":
        return seconds == 0
    if status == "retry":
        return 300 <= seconds <= 86700
    return status == "ok" and 300 <= seconds <= 86400


def config(raw):
    required = {"port", "tenant", "username", "service", "identifier"}
    if (not isinstance(raw, dict) or not required <= raw.keys() <= required | {"interval", "days"}
            or raw["service"] not in SERVICES or not isinstance(raw["tenant"], str)
            or not isinstance(raw["username"], str)):
        raise Problem("Invalid sync configuration.")
    Agenda(raw["port"], raw["tenant"], raw["username"])
    _text(raw["identifier"], 512)
    interval = raw.get("interval", 900)
    if not _valid_delay("ok", interval):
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


def health(value):
    """Validate server timestamps and the public status before surfacing them."""
    if value is None:
        return None
    if (not isinstance(value, dict) or set(value) != {"status", "seen", "next"}
            or any(type(value[k]) is not int or not 0 <= value[k] < 10**14 for k in ("seen", "next"))):
        raise Problem("Invalid sync health.")
    delay_ms = value["next"] if value["status"] == "blocked" else value["next"] - value["seen"]
    if delay_ms % 1000 or not _valid_delay(value["status"], delay_ms // 1000):
        raise Problem("Invalid sync health.")
    return value


_REQUEST = {
    "status": set(),
    "enable": {"version"},
    "apply": {"version", "consent", "events"},
    "stop": {"consent"},
    "remove": {"consent"},
    "health": {"version", "consent", "healthRevision", "status", "delay"},
}
_RECEIPT = {"source", "service", "version", "enabled", "count", "consent", "checked"}


def _request(action, fields):
    keys = set(fields)
    if action == "apply" and "interval" in keys:
        if not _valid_delay("ok", fields["interval"]):
            raise Problem("Invalid sync interval.")
        keys.remove("interval")
    if (not isinstance(action, str) or keys != _REQUEST.get(action)
            or any(not uuid(fields[k]) for k in keys & {"version", "consent", "healthRevision"})):
        raise Problem("Invalid sync request.")
    if action == "health" and (fields["status"] not in ("retry", "blocked")
                               or not _valid_delay(fields["status"], fields["delay"])):
        raise Problem("Invalid sync report.")


def _receipt(result, service, source):
    if (not isinstance(result, dict) or result.get("service") != service or result.get("source") != source
            or not uuid(result.get("version")) or type(result.get("enabled")) is not bool
            or type(result.get("count")) is not int or not 0 <= result["count"] <= 100
            # src/agenda.rt appends this UI-only boolean to every HTTP receipt.
            or type(result.get("paired", False)) is not bool
            or set(result) - {"paired"} not in (_RECEIPT, _RECEIPT | {"health", "healthRevision"})
            or result["checked"] is not None and (type(result["checked"]) is not int or result["checked"] < 0)
            or result["consent"] is not None and not uuid(result["consent"])
            or result["consent"] is None and (result["enabled"] or result["count"] or result["checked"] is not None)):
        raise Problem("Invalid sync receipt.")
    # Missing sources and older servers omit both fields. Never infer support
    # from a grant alone, or treat a granted source as a running worker.
    if "healthRevision" in result:
        if result["consent"] is None or not uuid(result["healthRevision"]):
            raise Problem("Invalid sync revision.")
        report = health(result["health"])
        if report and (result["enabled"] == (report["status"] == "blocked")
                       or report["status"] == "ok" and report["seen"] != result["checked"]):
            raise Problem("Inconsistent sync health.")
    return result


def _verify_health(action, fields, result):
    report = result.get("health")
    if action == "health":
        status, delay = fields["status"], fields["delay"]
        version_changed = result["version"] != fields["version"]
        if result.get("healthRevision") == fields["healthRevision"] or version_changed != (status == "blocked"):
            raise Problem("Could not verify the sync report revision.")
    elif action == "apply" and "interval" in fields:
        status, delay = "ok", fields["interval"]
    else:
        if action != "status" and report is not None:
            raise Problem("Unexpected sync health.")
        return
    if (report is None or report["status"] != status
            or status != "blocked" and report["next"] - report["seen"] != delay * 1000):
        raise Problem("Could not verify the sync report.")


class SyncAgenda(Agenda):
    def sync(self, action, source, service, **fields):
        _request(action, fields)
        if not isinstance(source, str) or not re.fullmatch("[a-f0-9]{64}", source) or service not in SERVICES:
            raise Problem("Invalid source.")
        reply = self._post("agenda", action="sync-" + action, expected=self._owner,
                           source=source, service=service, **fields)
        result = _receipt(reply, service, source)
        if action in ("enable", "apply"):
            if not result["enabled"] or result["version"] == fields["version"]:
                raise Problem("Could not verify the new sync version.")
        if action in ("apply", "stop", "health") and result["consent"] != fields["consent"]:
            raise Revoked("Consent changed.")
        _verify_health(action, fields, result)
        if action == "apply" and (result["count"] != len(fields["events"]) or result["checked"] is None):
            raise Problem("Could not verify the stored item count.")
        if action == "stop" and result["enabled"] or action == "remove" and result["consent"] is not None:
            raise Problem("Could not verify that sync stopped.")
        return result


def session(store, cfg):
    from .connect_store import credential
    return authenticated(cfg, credential(store, cfg, "ratchet"))


def check_password(credentials):
    if (set(credentials) != {"password"} or not isinstance(credentials["password"], str)
            or len(credentials["password"]) < 12 or len(credentials["password"].encode()) > 72):
        raise Problem("Invalid local credentials.")


@contextmanager
def authenticated(cfg, credentials):
    check_password(credentials)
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

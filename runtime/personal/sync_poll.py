"""One worker per directory. A failed or partial scan never becomes a deletion."""

from datetime import datetime, timezone
import random
import re
import sys
import time

from . import sync_calendar, sync_drive, sync_github
from .client import Problem, Revoked
from .sync_api import config, digest, events, session, uuid
from .sync_auth import authorize


def grant(store):
    record = store.read("grant.json", optional=True)
    if record is None:
        return None
    if (set(record) != {"config", "source", "account", "consent", "running"}
            or config(record["config"]) != record["config"] or type(record["running"]) is not bool
            or not isinstance(record["account"], str) or not re.fullmatch("[a-f0-9]{64}", record["account"])
            or not isinstance(record["source"], str) or not re.fullmatch("[a-f0-9]{64}", record["source"])
            or not (uuid(record["consent"]) or record["consent"] is None and not record["running"])):
        raise Problem("Invalid grant. Check the original private directory.")
    return record


def _active(store, record, credentials=None):
    if grant(store) != record or not record["running"]:
        raise Revoked("Local sync is off.")
    if config(store.read("config.json")) != record["config"]:
        raise Revoked("Configuration changed.")
    if credentials is not None and store.read("provider.json") != credentials:
        raise Revoked("Credentials changed during verification.")


def identify(cfg, credentials, before_read=None, expected=None):
    api, account = authorize(cfg["service"], credentials)
    if expected is not None and digest(cfg["service"], account) != expected:
        raise Revoked("Provider account changed.")
    api.before_read = before_read
    identity = cfg["identifier"]
    if cfg["service"] == "github":
        identity = sync_github.resolve(api, identity)
    elif expected is None:
        # Verify the selected Google resource before asking for ongoing
        # consent. Subsequent scans recheck access on their own first page.
        reader = sync_calendar if cfg["service"] == "calendar" else sync_drive
        reader.verify(api, identity)
    return api, account, identity, digest(cfg["service"], account, identity)


def snapshot(api, cfg, source, identity, now):
    service = cfg["service"]
    args = (api, cfg["identifier"], now, cfg.get("days", 14))
    if service == "github":
        rows = sync_github.collect(*args, expected_id=identity)
    elif service == "calendar":
        rows = sync_calendar.collect(*args)
    else:
        rows = sync_drive.collect(*args)
    return events(source, service, rows)


def poll(store, record):
    cfg = record["config"]
    scope = record["source"], cfg["service"]
    started = time.monotonic()
    _active(store, record)
    with session(store, cfg) as local:
        before = local.sync("status", *scope)
        if not before["enabled"] or before["consent"] != record["consent"]:
            raise Revoked("Sync consent changed.")
        _active(store, record)
        credentials = store.read("provider.json")
        try:
            api, _, identity, source = identify(cfg, credentials, lambda: _active(store, record, credentials),
                                                expected=record["account"])
            if source != record["source"]:
                raise Revoked("Provider account or source changed.")
            _active(store, record, credentials)
            now = datetime.now(timezone.utc).replace(microsecond=0)
            items = snapshot(api, cfg, source, identity, now)
            _active(store, record, credentials)
            verified = snapshot(api, cfg, source, identity, now)
            _active(store, record, credentials)
            if items != verified or time.monotonic() - started > 300:
                raise Problem("Source changed during verification.")
        except Revoked:
            # Stop the exact old generation only. Local suspension also works
            # when the server is offline or another worker has replaced us.
            if grant(store) == record:
                try:
                    local.sync("stop", *scope, consent=record["consent"])
                except Problem:
                    pass
            raise
        return local.sync("apply", *scope, version=before["version"], consent=record["consent"], events=items)


def state(store, record):
    saved = store.read("state.json", optional=True)
    if saved is None or saved.get("consent") != record["consent"]:
        return {"failures": 0, "next": 0, "result": "pending"}
    if (saved.get("result") not in ("ok", "retry", "suspended")
            or type(saved.get("failures")) is not int or not 0 <= saved["failures"] <= 16
            or type(saved.get("next")) is not int or not 0 <= saved["next"] < 10**12):
        raise Problem("Invalid local sync status.")
    return {key: saved[key] for key in ("failures", "next", "result")}


def _save(store, record, outcome, attempts, delay):
    with store.lock("control.lock"):
        if grant(store) != record:
            return False
        if outcome == "suspended":
            store.write("grant.json", {**record, "running": False})
        store.write("state.json", {"consent": record["consent"], "result": outcome,
                                   "failures": attempts, "next": int(time.time()) + delay})
        return True


def worker(store, once):
    with store.lock("worker.lock"):
        record = grant(store)
        if not record or not record["running"]:
            print("Sync is off. Enable it from a private terminal.", file=sys.stderr)
            return 1 if once else 0
        interval = record["config"]["interval"]
        while grant(store) == record:
            previous = state(store, record)
            remaining = previous["next"] - time.time()
            if remaining > 0 and (not once or previous["failures"]):
                if once:
                    print("Retry deferred. Check sync status.", file=sys.stderr)
                    return 1
                time.sleep(min(2, remaining))
                continue
            try:
                receipt = poll(store, record)
            except Revoked:
                _save(store, record, "suspended", 0, 0)
                print("Sync suspended. Verify access, account and consent.", file=sys.stderr)
                return 1 if once else 0
            except Problem:
                failures = min(previous["failures"] + 1, 16)
                delay = min(max(interval, 21600), interval * 2 ** (failures - 1))
                delay += random.randint(0, min(300, delay // 5))
                _save(store, record, "retry", failures, delay)
                print("Sync unconfirmed. Retry scheduled.", file=sys.stderr)
                if once:
                    return 1
            else:
                if not _save(store, record, "ok", 0, interval):
                    return 1 if once else 0
                print(f"Sync verified. Stored items {receipt['count']}.", flush=True)
                if once:
                    return 0
        return 0

"""One worker per directory. A failed or partial scan never becomes a deletion."""

from datetime import datetime, timezone
import random
import re
import sys
import time

from . import sync_calendar, sync_drive, sync_github
from .client import Problem, Revoked
from .connect_store import check_grant, credential
from .sync_api import config, digest, events, session, uuid
from .sync_auth import authorize


def grant(store):
    record = store.read("grant.json", optional=True)
    if record is None:
        return None
    if (set(record) - {"binding"} != {"config", "source", "account", "consent", "running"}
            or ("binding" in record and (type(record["binding"]) is not str
                                         or not re.fullmatch("[a-f0-9]{64}", record["binding"])))
            or config(record["config"]) != record["config"] or type(record["running"]) is not bool
            or not isinstance(record["account"], str) or not re.fullmatch("[a-f0-9]{64}", record["account"])
            or not isinstance(record["source"], str) or not re.fullmatch("[a-f0-9]{64}", record["source"])
            or not (uuid(record["consent"]) or record["consent"] is None and not record["running"])):
        raise Problem("Invalid grant. Check the original private directory.")
    return record


def _active(store, record, credentials=None):
    if grant(store) != record or not record["running"]:
        raise Revoked("Local sync is off.")
    check_grant(store, record)
    if config(store.read("config.json")) != record["config"]:
        raise Revoked("Configuration changed.")
    if credentials is not None and credential(store, record["config"], "provider") != credentials:
        raise Revoked("Credentials changed during verification.")


def identify(cfg, credentials, before_read=None, expected=None, *, connected=False, review=False):
    auth_options = {"connected": True} if connected else {}
    api, account = authorize(cfg["service"], credentials, before_read, **auth_options)
    if expected is not None and digest(cfg["service"], account) != expected:
        raise Revoked("Provider account changed.")
    api.before_read = before_read
    identity = cfg["identifier"]
    if cfg["service"] == "github":
        options = {"public_owner": account} if connected else {}
        identity = sync_github.resolve(api, identity, **options)
    elif expected is None or review:
        # Verify the selected Google resource before asking for ongoing
        # consent. Subsequent scans recheck access on their own first page.
        reader = sync_calendar if cfg["service"] == "calendar" else sync_drive
        reader.verify(api, identity)
    return api, account, identity, digest(cfg["service"], account, identity)


def snapshot(api, cfg, source, identity, now, public_owner=None):
    service = cfg["service"]
    args = (api, cfg["identifier"], now, cfg.get("days", 14))
    if service == "github":
        rows = sync_github.collect(*args, expected_id=identity, public_owner=public_owner)
    elif service == "calendar":
        rows = sync_calendar.collect(*args)
    else:
        rows = sync_drive.collect(*args)
    return events(source, service, rows)


def _eligible(status, record):
    if (not status["enabled"] or status["consent"] != record["consent"]
            or (status.get("health") or {}).get("status") == "blocked"):
        raise Revoked("Sync consent changed.")


def _report(local, scope, before, delay):
    # One compare-and-set against the original receipt. Never refresh a stale
    # report or replay a request whose result might already have committed.
    try:
        if "healthRevision" in before:
            local.sync("health", *scope, version=before["version"], consent=before["consent"],
                       healthRevision=before["healthRevision"], status="retry" if delay else "blocked",
                       delay=delay)
        elif not delay:
            local.sync("stop", *scope, consent=before["consent"])
    except Problem:
        pass


def _unmanaged():
    """A foreground worker has no startup registration to revalidate."""


def poll(store, record, *, on_failure=None, check=None):
    # Registration loss is a supervisor exit, never an account failure.
    check = _unmanaged if check is None else check
    check()
    cfg = record["config"]
    scope = record["source"], cfg["service"]
    started = time.monotonic()
    _active(store, record)
    check()
    login = session(store, cfg)  # Reading the password can block on Keychain.
    check()
    with login as local:
        check()
        before = local.sync("status", *scope)
        check()
        _eligible(before, record)
        reports = "healthRevision" in before
        _active(store, record)
        check()
        credentials = credential(store, cfg, "provider")
        reportable = True

        def guard(*, request=False):
            # The server may revoke a source while account verification or a
            # page request is in flight. A failed gate is not a provider error.
            nonlocal reportable
            reportable = False
            check()
            _active(store, record, credentials)
            check()
            if reports or request:
                current = local.sync("status", *scope)
                _eligible(current, record)
                if (reports and "healthRevision" not in current) or current["version"] != before["version"]:
                    raise Problem("Sync changed during verification.")
                _active(store, record)
                if time.monotonic() - started > 300:
                    raise Problem("Sync verification timed out.")
                check()
            reportable = True

        def before_request():
            # Legacy servers also support status. Recheck even without health.
            guard(request=True)

        try:
            guard()
            connected = "binding" in record
            api, account, identity, source = identify(cfg, credentials, before_request,
                                                      expected=record["account"], connected=connected)
            if source != record["source"]:
                raise Revoked("Provider account or source changed.")
            guard()
            now = datetime.now(timezone.utc).replace(microsecond=0)
            items = snapshot(api, cfg, source, identity, now, account if connected else None)
            guard()
            verified = snapshot(api, cfg, source, identity, now, account if connected else None)
            check()
            _active(store, record, credentials)
            if items != verified or time.monotonic() - started > 300:
                raise Problem("Source changed during verification.")
        except Problem as error:
            check()
            if reportable and grant(store) == record:
                delay = on_failure(error) if on_failure else (0 if isinstance(error, Revoked) else cfg["interval"])
                if delay is not None:
                    check()
                    _report(local, scope, before, delay)
            raise
        # Apply is the only success report. A lost reply must never be
        # followed by a failure report that could obscure that success.
        options = {"interval": cfg["interval"]} if reports else {}
        check()
        return local.sync("apply", *scope, version=before["version"], consent=record["consent"],
                          events=items, **options)


def state(store, record):
    saved = store.read("state.json", optional=True)
    if saved is None or saved.get("consent") != record["consent"]:
        return {"failures": 0, "next": 0, "result": "pending"}
    if (saved.get("result") not in ("ok", "retry", "suspended")
            or type(saved.get("failures")) is not int or not 0 <= saved["failures"] <= 16
            or (saved["result"] == "retry") != (saved["failures"] > 0)
            or type(saved.get("next")) is not int or not 0 <= saved["next"] < 10**12):
        raise Problem("Invalid local sync status.")
    return {key: saved[key] for key in ("failures", "next", "result")}


def _save(store, record, outcome, attempts, delay, check):
    check()
    with store.lock("control.lock"):
        if grant(store) != record:
            return False
        check()
        if outcome == "suspended":
            store.write("grant.json", {**record, "running": False})
        store.write("state.json", {"consent": record["consent"], "result": outcome,
                                   "failures": attempts, "next": int(time.time()) + delay if delay else 0})
        return True


def _failure_handler(store, record, previous, check):
    # Persist exactly once, before a best-effort report. A restart during an
    # outage must respect the same delay or the same local suspension.
    saved = False
    delay = None

    def save(error):
        nonlocal saved, delay
        if not saved:
            saved = True
            if isinstance(error, Revoked):
                outcome, failures, seconds = "suspended", 0, 0
            else:
                interval = record["config"]["interval"]
                failures = min(previous["failures"] + 1, 16)
                seconds = min(max(interval, 21600), interval * 2 ** (failures - 1))
                seconds += random.randint(0, min(300, seconds // 5))
                outcome = "retry"
            if _save(store, record, outcome, failures, seconds, check):
                delay = seconds
        return delay

    return save


def worker(store, once, *, check=None):
    check = _unmanaged if check is None else check
    with store.lock("worker.lock"):
        check()
        record = grant(store)
        if not record or not record["running"]:
            print("Sync is off. Enable it from a private terminal.", file=sys.stderr)
            return 1 if once else 0
        interval = record["config"]["interval"]
        while True:
            check()
            if grant(store) != record:
                return 0
            previous = state(store, record)
            # A partially restored directory can pair an old running flag
            # with a suspension. Only a new consent may clear that evidence.
            if previous["result"] == "suspended":
                _save(store, record, "suspended", 0, 0, check)
                print("Sync suspended. Check sync status before restoring access.", file=sys.stderr)
                return 1 if once else 0
            remaining = previous["next"] - time.time()
            if remaining > 0 and (not once or previous["failures"]):
                if once:
                    print("Retry deferred. Check sync status.", file=sys.stderr)
                    return 1
                time.sleep(min(2, remaining))
                continue
            failed = _failure_handler(store, record, previous, check)
            try:
                receipt = poll(store, record, on_failure=failed, check=check)
            except Problem as error:
                delay = failed(error)
                if delay is None:
                    if grant(store) == record:
                        raise  # A local storage failure must reach the supervisor.
                    return 1 if once else 0
                if delay == 0:
                    print("Sync suspended. Check sync status before restoring access.", file=sys.stderr)
                    return 1 if once else 0
                print("Sync unconfirmed. Retry scheduled.", file=sys.stderr)
                if once:
                    return 1
            else:
                if not _save(store, record, "ok", 0, interval, check):
                    return 1 if once else 0
                print(f"Sync verified. Stored items {receipt['count']}.", flush=True)
                if once:
                    return 0

"""Install or remove one explicitly reviewed macOS login job, never a sync grant."""

import json
import os
import secrets
import sys
import time

from . import sync_agent_consent as consent, sync_agent_identity as identity
from . import sync_agent_job as job, sync_launchctl as supervisor
from .client import Problem, Revoked
from .sync_agent_files import AgentFile
from .sync_poll import grant, worker


_ACTIVE = "agent.json"
_PENDING = "agent-pending.json"
_CHANGED = "Background setup changed. Check background status before trying again."
_CONFLICT = "A different or unverified login job uses this name. Leave it untouched and review your setup."
_CLEANUP = 'Installation unconfirmed. Check background status and use background stop before trying again.'


def _registration(store):
    """Pending dominates active during publication, interruption and removal."""
    pending = store.read(_PENDING, optional=True)
    current = store.read(_ACTIVE, optional=True)
    if pending is None and current is None:
        return None, False
    r = pending if pending is not None else current
    folder = store.identity()
    if (not identity.validate(r) or (current is not None and current != r)
            or r["directory"] != str(store.location()) or r["uid"] != os.getuid()
            or (r["storeDevice"], r["storeInode"]) != (folder.st_dev, folder.st_ino)):
        raise Problem(_CONFLICT)
    return r, pending is not None


def _inspect(store):
    registration, pending = _registration(store)
    label = registration["label"] if registration else identity.label(store.location())
    with AgentFile(label) as file:
        data = file.read()
        live = supervisor.inspect(label)
        if registration is None and (data is not None or live is not None):
            raise Problem(_CONFLICT)
        if data is not None and data != job.encoded(registration):
            raise Problem(_CONFLICT)
        if live and (live["path"] != str(file.path) or live["args"] != job.definition(registration)["ProgramArguments"]):
            raise Problem(_CONFLICT)
        if file.read() != data or _registration(store) != (registration, pending):
            raise Problem(_CHANGED)
        return registration, pending, file.path, data, live


def _status(store):
    registration, pending, _, data, live = _inspect(store)
    if registration is None:
        status = "absent"
    elif pending or data is None:
        status = "interrupted"
    elif not identity.active(store, registration, grant(store)):
        status = "stale"
    elif not live:
        status = "unloaded"
    else:
        status = live["state"]
    report = dict(state=status, loaded=bool(live), startup=data is not None)
    if live and "lastExitCode" in live:
        report["lastExitCode"] = live["lastExitCode"]
    if status == "running":
        report["pid"] = live["pid"]
    elif status == "loaded":
        report["recovery"] = ('No running process confirmed. Check ./ratchet personal sync status "$store". '
                              'If the job stays idle, check login permissions and the original paths.')
    if status in ("interrupted", "stale", "unloaded"):
        report["recovery"] = 'Run ./ratchet personal sync background stop "$store" before installing again.'
    print(json.dumps(report))
    return 0


def _available(store):
    registration, _, path, _, _ = _inspect(store)
    if registration is not None:
        raise Problem("Background setup already exists. Review background status and stop it before reinstalling.")
    return path


def _activate(store, registration, record, path):
    with AgentFile(registration["label"], create=True) as file:
        if file.path != path or file.read() is not None or _registration(store)[0] is not None:
            raise Problem(_CHANGED)
        data = job.encoded(registration)
        store.write(_PENDING, registration)
        try:
            file.create(data)
            if (file.read() != data or identity.identity(store, record, registration["instance"]) != registration
                    or _registration(store) != (registration, True) or supervisor.inspect(registration["label"])):
                raise Problem(_CHANGED)
            # Inspection can block. Pin the exact bytes and parent directory
            # again before handing a path to the operating system.
            if _registration(store) != (registration, True) or file.read() != data:
                raise Problem(_CHANGED)
            supervisor.bootstrap(path)
            # Even a successful exit does not prove which job was loaded.
            current, pending, found, installed, live = _inspect(store)
            if (not pending or current != registration or found != path or not live or installed != data
                    or identity.identity(store, record, registration["instance"]) != registration):
                raise Problem(_CHANGED)
            file.recheck()
            store.write(_ACTIVE, registration)
            store.delete(_PENDING)
        except Problem:
            # Unknown bootstrap results are never replayed. A pending job
            # cannot poll and can be cleaned up offline with background stop.
            raise Problem(_CLEANUP) from None


def _plan(store, domain, install):
    record = grant(store)
    consent.ready(store, record)
    registration = identity.identity(store, record, secrets.token_hex(16))
    path = AgentFile(registration["label"]).path
    job.preview(registration, path, domain, record)
    if not install:
        return 0
    if _available(store) != path:
        raise Problem(_CHANGED)
    if input("Type INSTALL to verify access and start this login job. ") != "INSTALL":
        print("Cancelled. No login job was installed.")
        return 0
    with store.lock("worker.lock"):
        if (identity.identity(store, record, registration["instance"]) != registration
                or _available(store) != path):
            raise Problem(_CHANGED)
        print("Verifying access to the approved source...", flush=True)
        try:
            consent.verify(store, record)
        except Revoked:
            raise Problem('Access expired or changed. Check ./ratchet personal sync status "$store" '
                          'and restore access before installing a login job.') from None
        except Problem:
            raise Problem('Could not verify access. Check the local server and retry '
                          './ratchet personal sync once "$store" before installing.') from None
        with store.lock("control.lock"):
            consent.ready(store, record)
            if (identity.identity(store, record, registration["instance"]) != registration
                    or _available(store) != path):
                raise Problem(_CHANGED)
            _activate(store, registration, record, path)
    print("Login job loaded. Verify startup and the last accepted scan separately.")
    print('./ratchet personal sync background status "$store"')
    print('./ratchet personal sync status "$store"')
    return 0


def _stop(store):
    before = _inspect(store)
    registration, _, path, data, _ = before
    if not registration:
        print("No managed login job is installed.")
        return 0
    print(f"Stop automatic startup and unload {registration['label']} from {path}")
    print("The sync grant, credentials, stored items and polling schedule will remain.")
    if input("Type STOP to remove this login job. ") != "STOP":
        print("Cancelled.")
        return 0
    with store.lock("control.lock"):
        if _inspect(store) != before:
            raise Problem(_CHANGED)
        # Fence a live worker before unloading. If bootout fails, retain
        # the pending receipt and file so this exact stop can be retried.
        store.write(_PENDING, registration)
        store.delete(_ACTIVE)
        current, pending, found, installed, loaded = _inspect(store)
        # Setting pending can make the worker exit between inspections.
        # The second inspection checks exact ownership even if the PID changed.
        if (current, pending, found, installed) != (registration, True, path, data):
            raise Problem(_CHANGED)
        if loaded:
            supervisor.bootout(path)
            if supervisor.inspect(registration["label"]) is not None:
                raise Problem("The job may still be unloading. Check background status and retry background stop.")
        if data is not None:
            with AgentFile(registration["label"], create=True) as file:
                if file.path != path or _registration(store) != (registration, True):
                    raise Problem(_CHANGED)
                file.remove(data)
        if _inspect(store) != (registration, True, path, None, None):
            raise Problem(_CHANGED)
        store.delete(_PENDING)
    print("Automatic startup removed. Sync permission and credentials are unchanged.")
    return 0


def manage(store, action):
    domain = supervisor.domain()
    if action == "status":
        return _status(store)
    if action == "preview":
        return _plan(store, domain, False)
    if not all(stream.isatty() for stream in (sys.stdin, sys.stdout, sys.stderr)):
        raise Problem("Use a private interactive terminal to manage automatic startup.")
    if action == "install":
        return _plan(store, domain, True)
    if action in ("stop", "remove"):
        return _stop(store)
    raise Problem("Unknown background action.")


class _Stopped(Exception):
    """The job lost its authority. Leave local and server grants alone."""


def supervised(store, instance):
    """Only an activated registration may start or resume scheduled reads."""
    try:
        return _resume(store, instance)
    except Problem:
        # Missing or superseded local installations cannot be restarted.
        return 0


def _resume(store, instance):
    supervisor.domain()
    # launchd may start the process while bootstrap itself is still returning.
    # A pending record alone never grants access, even if installation crashed.
    for _ in range(60):
        registration, pending = _registration(store)
        if not registration or instance != registration["instance"]:
            return 0
        if not pending:
            break
        time.sleep(0.25)
    else:
        return 0
    record = grant(store)
    if not identity.active(store, registration, record):
        return 0
    expected = job.encoded(registration)

    def check():
        try:
            if _registration(store) != (registration, False):
                raise _Stopped()
            with AgentFile(registration["label"]) as file:
                if file.read() != expected:
                    raise _Stopped()
            if not identity.active(store, registration, record):
                # The worker must be able to send its final blocked report
                # after it durably suspended this grant and only this grant.
                if not identity.suspended(store, registration, record):
                    raise _Stopped()
        except Problem:
            raise _Stopped() from None

    try:
        check()
        try:
            return worker(store, once=False, check=check)
        except Problem:
            check()
            return 1  # launchd may retry a temporary lease or local I/O failure.
    except _Stopped:
        return 0

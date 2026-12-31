"""Bind a managed sync launch to one approved grant, installation and private directory."""

import json
import os
from pathlib import Path
import re
import stat
import sys

from .client import Problem
from .connect_store import check_grant
from .sync_api import config, digest


_INVALID = "Sync registration changed. Review the directory, installation and current grant."
_NUMBERS = {
    "uid", "workspaceDevice", "workspaceInode", "storeDevice", "storeInode",
    "pythonDevice", "pythonInode", "pythonSize", "pythonMtime",
}
_PATHS = {"directory", "workspace", "python"}
_FIELDS = _NUMBERS | _PATHS | {"grant", "instance", "label"}


def _workspace():
    return Path(__file__).resolve().parents[2]


def _label(workspace, directory):
    return "local.ratchet.sync." + digest(workspace, directory)[:16]


def label(directory):
    """Use the same job name as the existing manual launchd export."""
    return _label(str(_workspace()), str(Path(directory)))


def _path(value):
    if (type(value) is not str or not value.isprintable() or not value.startswith("/")
            or value.startswith("//") or value == "/"):
        return False
    path = Path(value)
    return ".." not in path.parts and str(path) == value


def _instance(value):
    return type(value) is str and bool(re.fullmatch("[0-9a-f]{32}", value))


def validate(registration):
    """Check stored fields without opening old paths or requiring an active grant."""
    r = registration
    if type(r) is not dict or set(r) != _FIELDS:
        return False
    return (all(_path(r[key]) for key in _PATHS)
            and all(type(r[key]) is int and 0 <= r[key] < 2**64 for key in _NUMBERS)
            and r["uid"] < 2**32 and all(r[key] for key in ("workspaceInode", "storeInode", "pythonInode"))
            and _instance(r["instance"]) and type(r["grant"]) is str
            and bool(re.fullmatch("[0-9a-f]{64}", r["grant"]))
            and r["label"] == _label(r["workspace"], r["directory"]))


def _trusted_python(info, uid):
    # The macOS framework installer can supply a 0775 root:wheel binary.
    forbidden = 0o002 if (info.st_uid, info.st_gid) == (0, 0) else 0o022
    return (stat.S_ISREG(info.st_mode) and info.st_uid in (0, uid)
            and info.st_mode & 0o111 and not info.st_mode & forbidden)


def identity(store, record, instance):
    """Build the private registration. Never open provider or Ratchet credentials."""
    return _fingerprint(store, record, instance, suspended=False)


def _fingerprint(store, record, instance, *, suspended):
    from .sync_poll import grant

    if type(record) is not dict or record.get("running") is not True or not _instance(instance):
        raise Problem(_INVALID)
    try:
        directory = str(store.location())
        folder = store.identity()
        workspace = str(_workspace())
        executable = sys.executable
        if not all(_path(value) for value in (directory, workspace, executable)):
            raise Problem(_INVALID)
        checkout = os.stat(workspace, follow_symlinks=False)
        python = os.stat(executable)
        uid = os.getuid()
        if (uid != os.geteuid() or not stat.S_ISDIR(checkout.st_mode)
                or checkout.st_uid not in (0, uid) or checkout.st_mode & 0o022
                or not _trusted_python(python, uid)):
            raise Problem(_INVALID)
        current = grant(store)
        expected = dict(record, running=False) if suspended else record
        if current != expected or config(store.read("config.json")) != config(record["config"]):
            raise Problem(_INVALID)
        check_grant(store, current)
        # Finder metadata updates can change ctime without changing code.
        # Pin the executable inode, size and content modification time.
        fields = dict(label=_label(workspace, directory), instance=instance, uid=uid,
                      workspace=workspace, workspaceDevice=checkout.st_dev, workspaceInode=checkout.st_ino,
                      directory=directory, storeDevice=folder.st_dev, storeInode=folder.st_ino,
                      python=executable, pythonDevice=python.st_dev, pythonInode=python.st_ino,
                      pythonSize=python.st_size, pythonMtime=python.st_mtime_ns)
        # Bind the complete canonical grant, including browser binding if present.
        # Neither the consent token nor the account and collection IDs are copied.
        snapshot = json.dumps([fields, record], sort_keys=True, separators=(",", ":"))
        fields["grant"] = digest("ratchet-sync-agent-v1", snapshot)
        if not validate(fields):
            raise Problem(_INVALID)
        return fields
    except (OSError, ValueError, TypeError, RecursionError, OverflowError, RuntimeError):
        raise Problem(_INVALID) from None


def active(store, registration, record):
    """Reject stale jobs and re-read the registration after checking path and grant identity."""
    from .sync_poll import grant
    if not validate(registration):
        return False
    try:
        if identity(store, record, registration["instance"]) != registration:
            return False
        saved = store.read("agent.json", optional=True)
        return (validate(saved) and saved == registration and grant(store) == record
                and str(store.location()) == registration["directory"])
    except Problem:
        return False


def suspended(store, registration, record):
    """Recognize only this worker's final report after its durable suspension."""
    from .sync_poll import grant, state
    if not validate(registration) or not record:
        return False
    try:
        return (_fingerprint(store, record, registration["instance"], suspended=True) == registration
                and state(store, record)["result"] == "suspended"
                and store.read("agent.json", optional=True) == registration
                and store.read("agent-pending.json", optional=True) is None
                and grant(store) == dict(record, running=False))
    except Problem:
        return False

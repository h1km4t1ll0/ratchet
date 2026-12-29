"""The file allowlist and private directory shared by the chat host and its child."""

import json
import os
import re

from artifacts import DRAFT
import chat_retry
from session import _unique_fields
from checkout import _FILE_BYTES, _PRIVATE, _SOURCE
from progress import PROOF_STEPS, public_task


_ID = re.compile(r"[a-zA-Z0-9_-]{1,64}")
_KEY = re.compile(r"[a-f0-9]{32}")
_REVISION = re.compile(r"[a-f0-9]{40}")


def _matches(pattern, text):
    return isinstance(text, str) and pattern.fullmatch(text) is not None


def _files(files):
    return (isinstance(files, list) and 1 <= len(files) <= 8
            and all(_matches(_SOURCE, f) and len(f) <= 512 and not _PRIVATE.search(f) for f in files)
            and len(set(files)) == len(files))


def task_details(snapshot, phases):
    details = {}
    elapsed = snapshot.get("elapsedSeconds")
    if type(elapsed) is int and 0 <= elapsed <= 0xFFFF_FFFF:
        details["elapsedSeconds"] = elapsed
    # Full snapshots omit phases for compatibility. Focused snapshots retain the single phase.
    task = snapshot.get("task")
    if isinstance(task, dict):
        if type(task.get("phases", 4)) is not int or task.get("phases", 4) != phases:
            raise ValueError("Different mission profile.")
        details["task"] = public_task(dict(task, phases=phases))
        details["task"].pop("outline", None)
    return details


def verification_details(snapshot, details, phases):
    """The host exposes no source, names or proposal text during checks."""
    task = details.get("task", {})
    if (snapshot.get("stage") != "verifying" or task.get("reviewState") != "approved"
            or task.get("completed") != phases):
        return {}
    result = {}
    step = snapshot.get("proofStep")
    if details.get("checkStage") == "proof" and not details.get("workerDelayed") and step in PROOF_STEPS:
        result["proofStep"] = step
    rows = snapshot.get("patchStats")
    if (isinstance(rows, list) and len(rows) == len(snapshot["files"])
            and all(isinstance(row, list) and len(row) == 2 and
                    all(type(n) is int and 0 <= n <= _FILE_BYTES for n in row) for row in rows)
            and any(a or b for a, b in rows)):
        result["patchStats"] = rows
    return result


def _goal(text):
    return isinstance(text, str) and text.strip() and "\0" not in text and len(text.encode()) <= 4096


def _folder(root, tenant):
    if not _matches(_ID, tenant):
        raise ValueError("Invalid tenant.")
    folder = root
    for part in ("build", "chat-develop", tenant):
        folder = folder / part
        folder.mkdir(mode=0o700, exist_ok=True)
        if folder.resolve(strict=True) != folder or not folder.is_dir():
            raise ValueError("Expected a local development directory.")
        info = folder.stat()
        if folder != root / "build" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise ValueError("Expected a private development directory.")
    return folder


def inputs(root, run, stream):
    raw = stream.read(32769)
    if len(raw) > 32768:
        raise ValueError("Oversized development input.")
    data = json.loads(raw, object_pairs_hook=_unique_fields)
    fields = {"tenant", "files", "goal", "base"}
    focused = isinstance(data, dict) and data.get("focused") is True
    if focused:
        fields.add("focused")
    if (not isinstance(data, dict) or set(data) not in (fields, fields | {"recheckOf", "checkpoint"})
            or not _matches(_REVISION, data["base"]) or not _goal(data["goal"]) or not _files(data["files"])
            or (focused and len(data["files"]) != 1)
            or not DRAFT.fullmatch(run.name) or run.parent != _folder(root, data["tenant"])):
        raise ValueError("Invalid development input.")
    if "recheckOf" in data:
        saved = chat_retry.approved(root, run.parent, data["recheckOf"], data)
        if run.name == saved.draft or data["checkpoint"] != chat_retry.fingerprint(saved):
            raise ValueError("The reviewed checkpoint changed.")
        return data, saved
    return data, None

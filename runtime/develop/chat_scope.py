"""The file allowlist and private directory shared by the chat host and its child."""

import os
import re

from checkout import _FILE_BYTES, _PRIVATE, _SOURCE


_ID = re.compile(r"[a-zA-Z0-9_-]{1,64}")
_KEY = re.compile(r"[a-f0-9]{32}")
_REVISION = re.compile(r"[a-f0-9]{40}")


def _matches(pattern, text):
    return isinstance(text, str) and pattern.fullmatch(text) is not None


def _files(files):
    return (isinstance(files, list) and 1 <= len(files) <= 8
            and all(_matches(_SOURCE, f) and len(f) <= 512 and not _PRIVATE.search(f) for f in files)
            and len(set(files)) == len(files))


def patch_counts(snapshot, task, phases):
    """The host exposes no source, names or proposal text during checks."""
    rows = snapshot.get("patchStats")
    if (snapshot.get("stage") != "verifying" or task.get("reviewState") != "approved"
            or task.get("completed") != phases or not isinstance(rows, list) or len(rows) != len(snapshot["files"])
            or any(not isinstance(row, list) or len(row) != 2 or
                   any(type(n) is not int or not 0 <= n <= _FILE_BYTES for n in row) for row in rows)
            or not any(a or b for a, b in rows)):
        return {}
    return {"patchStats": rows}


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

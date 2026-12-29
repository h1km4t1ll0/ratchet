"""Bind a chat verification retry to the original approved private evidence."""

import json
import os
import stat

from artifacts import DRAFT, directory, read_private
import checkout
import recovery
from progress import public_task
from session import _unique_fields


STAGES = ("setup", "proof", "tests")


def failure(folder, run, task, check):
    """Send a fixed stage, never stderr, review text or a host-supplied path."""
    if task.get("reviewState") == "rejected":
        return dict(reason="review")
    if task.get("reviewState") != "approved" or task.get("completed") != task.get("phases", 4) or check not in STAGES:
        return dict(reason="interrupted")
    # Keep path lookup local and bound to this run. No file contents cross
    # the channel, including when a compiler message quotes the input.
    if check == "proof" and DRAFT.fullmatch(run.name):
        try:
            meta = os.stat("checks.log", dir_fd=folder, follow_symlinks=False)
        except OSError:
            pass
        else:
            if stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1 and meta.st_uid == os.getuid() and not meta.st_mode & 0o077:
                return dict(reason=check, log=run.name)
    return dict(reason=check)


def fingerprint(saved):
    """Reuse the existing checkpoint checksum when crossing the private child pipe."""
    metadata = recovery.metadata(saved.draft, saved.base, saved.files, saved.goal, saved.run_id, saved.focused)
    return json.loads(recovery._record(metadata, saved.mission, saved.response, saved.diff))["checksum"]


def _private(folder):
    info = os.fstat(folder)
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Expected a private draft directory.")


def _records(folder, saved):
    for name, original in (("mission.json", saved.mission), ("response.json", saved.response),
                           ("change.diff", saved.diff)):
        if read_private(folder, name, len(original)) != original:
            raise ValueError("Different verification inputs.")


def _failed(path, saved, task, proposal):
    """Don't trust retryDraft as a path. It must name the already selected original."""
    with directory(path) as folder:
        _private(folder)
        _records(folder, saved)
        progress = json.loads(read_private(folder, "progress.json", 2 * 1024 * 1024),
                              object_pairs_hook=_unique_fields)
    expected = dict(branch="hex/" + path.name, mode="full", stage="stopped", base=saved.base, goal=saved.goal,
                    files=saved.files, diff=saved.diff.decode(), retryDraft=saved.draft,
                    title=proposal["title"], summary=proposal["summary"])
    if path.name != saved.draft:
        expected["recheckOf"] = saved.draft
    elif isinstance(progress, dict) and "recheckOf" in progress:
        raise ValueError("Expected the original mission.")
    if (not isinstance(progress, dict) or progress.get("checkStage") not in STAGES or "revision" in progress
            or progress.get("focused", False) is not saved.focused
            # Dict equality treats True, 1 and 1.0 as interchangeable counters.
            or json.dumps(progress.get("task"), sort_keys=True) != json.dumps(public_task(task), sort_keys=True)
            or any(progress.get(key) != value for key, value in expected.items())):
        raise ValueError("Not a failed verification of this mission.")
    return progress["checkStage"]


def approved(root, parent, draft, request, *, current=None, reason=None):
    """Validate the original receipt against committed sources, never an old checkout."""
    import develop

    saved = recovery.load_at(parent, draft)
    if (not saved.diff or saved.base != request["base"] or saved.files != request["files"]
            or request.get("focused", False) is not saved.focused
            or saved.goal != request["goal"] or checkout._head(root) != saved.base):
        raise ValueError("The original mission scope changed.")
    sources = {f: checkout._text(checkout._git(root, "cat-file", "blob", f"{saved.base}:{f}").decode())
               for f in saved.files}
    receipt = saved.restore(develop.request(saved.goal, sources, True, focused=saved.focused))
    proposal = develop.parse(receipt["reports"][-1])
    develop._match_locations(sources, proposal["edits"], receipt["sourceCheck"]["edits"])
    checkout._changes(sources, proposal["edits"])
    original = parent / saved.draft
    stage = _failed(original, saved, receipt["task"], proposal)
    if current is not None:
        if current.parent != parent or not DRAFT.fullmatch(current.name):
            raise ValueError("Different host mission.")
        if current != original:
            stage = _failed(current, saved, receipt["task"], proposal)
        if reason != stage:
            raise ValueError("Different verification stage.")
    return saved


def release(folder, run, saved, task, proposal):
    """Fresh retries copy the evidence. Only the original owns recheck.json."""
    if run.name == saved.draft or recovery.load_at(run.parent, saved.draft) != saved:
        raise ValueError("Different original approval.")
    _failed(run.parent / saved.draft, saved, task, proposal)
    _records(folder, saved)

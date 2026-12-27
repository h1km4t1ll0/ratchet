"""Private local evidence for completed development attempts rejected after one repair."""

import hashlib
import itertools
import json
import os
from pathlib import Path
import re
import unicodedata

if __package__:
    from .artifacts import DRAFT, directory, read_private
    from .session import valid_worker_calls
else:
    from artifacts import DRAFT, directory, read_private
    from session import valid_worker_calls


_FILE = "failure.json"
_LIMIT = 1024
_DIAGNOSIS = {
    "source": "Both proposals failed local source checks.",
    "mixed": "One proposal failed local source checks and the reviewer rejected the other.",
    "reviewer": "The reviewer rejected both proposals.",
}
_ADVICE = {
    "source": "Check the selected source excerpts against the committed files. "
              "Add a regression for a missing or ambiguous match",
    "mixed": "Check how the correction handles a source mismatch and a reviewer objection. "
             "Test both orders with the same one-repair limit",
    "reviewer": "Check how reviewer feedback reaches the implementer. "
                "Test a correction that addresses the objection",
}


def _scope(base, files):
    if (not isinstance(base, str) or not re.fullmatch(r"[a-f0-9]{40}(?:[a-f0-9]{24})?", base)
            or not isinstance(files, list) or not 1 <= len(files) <= 8
            or any(not isinstance(f, str) or len(f) > 512
                   or not re.fullmatch(r"src/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.rt", f) for f in files)
            or len(set(files)) != len(files)):
        return None
    return hashlib.sha256(json.dumps([base, sorted(files)], separators=(",", ":")).encode()).hexdigest()


def _rejected(task, prompt, calls):
    if (not isinstance(task, dict) or type(calls) is not int or not isinstance(prompt, str)
            or not prompt.strip() or len(prompt.encode()) > 8192):
        return False
    expected = dict(id="mission", prompt=prompt, status="failed", reviewState="rejected", repairs=1,
                    phases=4, completed=3, parallelism=2, callLimit=16, callsUsed=calls)
    extra = {"runId", "workerCalls", "reviewNote", "reviewKey", "updated", "error",
             "meteredCalls", "reportedTokens", "dependencies", "outline", "phaseUsage"}
    if set(task) - expected.keys() - extra:
        return False
    for key, value in expected.items():
        if type(task.get(key)) is not type(value) or task[key] != value:
            return False
    if "meteredCalls" in task or "reportedTokens" in task:
        metered, tokens = task.get("meteredCalls"), task.get("reportedTokens")
        return (type(metered) is int and type(tokens) is int and 0 <= metered <= calls
                and 0 <= tokens <= metered * (2**32 - 1))
    return True


def _evidence(task, scope):
    identity = task.get("runId")
    if (not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{32}", identity)
            or not isinstance(scope, str) or not re.fullmatch(r"[a-f0-9]{64}", scope)
            or not valid_worker_calls(task)):
        return None
    counts = task["workerCalls"]
    if min(counts[:3]) < 1 or counts[3] != 2:
        return None
    # A local rejection skips the reviewer call. A single call cannot tell
    # us which proposal failed locally. Never infer the order from model text.
    kind = ("source", "mixed", "reviewer")[counts[4]]
    return dict(version=1, scope=scope, runId=identity, kind=kind,
                workerCalls=counts.copy(), callsUsed=task["callsUsed"])


def _encode(record):
    return (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode()


def _read(parent, name):
    try:
        with directory(Path(name), parent) as folder:
            raw = read_private(folder, _FILE, _LIMIT)
        data = json.loads(raw)
        if isinstance(data, dict):
            record = _evidence(data, data.get("scope"))
            # Only the canonical private format is valid. This also excludes
            # duplicate keys, extra text and a label inconsistent with counts.
            if record and raw == _encode(record):
                return record
    except (OSError, ValueError, RecursionError):
        pass
    return None


def _create(folder, name, record):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=folder)
    with os.fdopen(fd, "wb") as stream:
        stream.write(_encode(record))


def _feedback(folder, run_id, note):
    # Treat reviewer output as private, untrusted text. It never enters the
    # diagnostic, the viewer, or the inputs for another model request.
    if not isinstance(note, str) or not note.strip() or len(note) > 512:
        return False
    if any(not c.isprintable() and unicodedata.category(c) != "Zs" for c in note):
        return False
    if len(note.encode()) > 512:
        return False
    try:
        _create(folder, "feedback.json", dict(version=1, runId=run_id, note=note))
    except OSError:
        return False
    return True


def record_rejection(run: Path, base: str, files: list[str], task: dict, prompt: str, calls: int,
                     *, save_feedback=False) -> str | None:
    """Offer one local diagnostic. Never retry a request or overwrite a record."""
    try:
        if not DRAFT.fullmatch(run.name) or not _rejected(task, prompt, calls):
            return None
        record = _evidence(task, _scope(base, files))
        if not record:
            return None
        match = None
        with directory(run.absolute().parent) as parent, directory(Path(run.name), parent) as folder:
            with os.scandir(parent) as entries:
                for entry in itertools.islice(entries, 256):
                    if entry.name == run.name or not DRAFT.fullmatch(entry.name):
                        continue
                    previous = _read(parent, entry.name)
                    if not previous:
                        continue
                    if previous["runId"] == record["runId"]:
                        return None
                    if previous["scope"] == record["scope"] and previous["kind"] == record["kind"]:
                        match = entry.name
            _create(folder, _FILE, record)
            saved = save_feedback is True and _feedback(folder, record["runId"], task.get("reviewNote"))
    except (OSError, ValueError):
        return None
    kind = record["kind"]
    message = _DIAGNOSIS[kind]
    if save_feedback is True:
        message += " Final note saved locally in feedback.json." if saved else " Could not save the final note."
    current = f"build/develop/{run.name}/{_FILE}"
    if not match:
        return f"{message} See {current}."
    return (f"{message} This pattern occurred in two missions on the same revision and selected files. "
            f"{_ADVICE[kind]} in tests/develop_mission.py. See build/develop/{match}/{_FILE} and {current}.")

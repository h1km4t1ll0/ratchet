"""One private handoff per tenant. A handoff never launches a worker."""

from dataclasses import dataclass
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re

from artifacts import DRAFT, directory, read_private, save_private
import chat_retry
import recovery

_NAME = "last-mission.json"


def _encode(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def _read(folder):
    return read_private(folder, _NAME, 2048)


def _replace(parent, value, previous=None):
    """Serialize claims across host processes. Never reuse a consumed retry."""
    with directory(parent) as folder:
        fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if previous is not None and _read(folder) != previous:
            raise ValueError("A newer mission has replaced this one.")
        save_private(parent / _NAME, value)


@dataclass
class Ticket:
    parent: Path
    record: dict
    raw: bytes

    @classmethod
    def claim(cls, run, tenant, chat, token, original, previous):
        record = dict(version=1, tenant=tenant, chat=chat, run=token, draft=run.name,
                      original=original.draft if original else run.name)
        raw = _encode(record)
        # Invalidate the previous result before Popen, including ambiguous launches.
        _replace(run.parent, raw, previous.raw if previous else None)
        return cls(run.parent, record, raw)

    def confirm(self, state, saved, code):
        """Seal only a checked terminal result observed by the parent process."""
        if "exit" in self.record:
            return
        if saved is None:
            saved = recovery.load_at(self.parent, self.record["original"])
        expected = 0 if state["stage"] == "ready" else (130 if state.get("verificationInterrupted") else 1)
        if code != expected:
            raise ValueError("The worker exit does not match the confirmed outcome.")
        record = dict(self.record, exit=code)
        raw = _seal(record, state, saved)
        _replace(self.parent, raw, self.raw)
        self.record, self.raw = record, raw

    def validate(self, state, saved):
        if self.raw != _seal(self.record, state, saved):
            raise ValueError("Different mission result.")
        with directory(self.parent) as folder:
            if _read(folder) != self.raw:
                raise ValueError("This mission is no longer current.")


def _seal(record, state, saved):
    # Detect mixed receipts and partial copies. The host owner controls these
    # files. Reconstruct the public response independently on every recovery.
    result = {k: v for k, v in state.items() if k not in ("run", "restored", "restoredFrom", "log")}
    data = _encode([record, result, chat_retry.fingerprint(saved)])
    return _encode(dict(record, checksum=hashlib.sha256(data).hexdigest()))


def latest(parent, tenant, chat):
    with directory(parent) as folder:
        raw = _read(folder)
    record = json.loads(raw)
    if (not isinstance(record, dict)
            or set(record) != {"version", "tenant", "chat", "run", "draft", "original", "exit", "checksum"}
            or record["tenant"] != tenant or record["chat"] != chat
            or type(record["version"]) is not int or record["version"] != 1
            or type(record["exit"]) is not int or record["exit"] not in (0, 1, 130)
            or not isinstance(record["run"], str) or not re.fullmatch("[0-9a-f]{32}", record["run"])
            or not isinstance(record["draft"], str) or not DRAFT.fullmatch(record["draft"])):
        raise ValueError("No matching confirmed mission.")
    del record["checksum"]
    # Validate the original name before opening either directory.
    saved = recovery.load_at(parent, record["original"])
    for draft in {saved.draft, record["draft"]}:
        with directory(parent / draft) as folder:
            info = os.fstat(folder)
            if info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ValueError("Expected a private mission.")
    return Ticket(parent, record, raw), saved

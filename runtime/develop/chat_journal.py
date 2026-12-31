"""One private handoff per tenant. A handoff never launches a worker."""

from contextlib import contextmanager
from dataclasses import dataclass
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from artifacts import DRAFT, directory, read_private, save_private
import chat_retry
import recovery

_NAME = "last-mission.json"


@contextmanager
def lease(parent):
    """Keep one open file description across launch, supervision and worker cleanup."""
    with directory(parent) as folder:
        fd = os.open("worker.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK,
                     0o600, dir_fd=folder)
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError("Expected a private worker lock.")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield fd
    finally:
        # Never unlock explicitly. A child may still hold the inherited descriptor.
        os.close(fd)


def busy(parent):
    try:
        with lease(parent):
            return False
    except BlockingIOError:
        return True


def _encode(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def _read(folder):
    return read_private(folder, _NAME, 2048)


def _replace(parent, value, previous=None, *, confirmation=False):
    """Serialize claims across host processes. Never reuse a consumed retry."""
    with directory(parent) as folder:
        fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if previous is not None:
            current = _read(folder)
            if confirmation and current == value:
                return  # The supervisor and bridge independently saw the same result.
            if current != previous:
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

    @classmethod
    def pending(cls, run, digest):
        """Only the exact unsealed claim supplied at launch may be handed off."""
        with directory(run.parent) as folder:
            raw = _read(folder)
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError("The launch ticket changed.")
        record = json.loads(raw)
        if (not isinstance(record, dict) or set(record) != {"version", "tenant", "chat", "run", "draft", "original"}
                or record["draft"] != run.name or record["tenant"] != run.parent.name):
            raise ValueError("Different launch ticket.")
        return cls(run.parent, record, raw)

    def cancel(self):
        """Make Stop durable before signalling, even if a confirmation races it."""
        with directory(self.parent) as folder:
            fcntl.flock(folder, fcntl.LOCK_EX)
            current = json.loads(_read(folder))
            if not isinstance(current, dict) or any(current.get(k) != v for k, v in self.record.items()):
                raise ValueError("This mission is no longer current.")
            save_private(self.parent / _NAME, _encode(dict(self.record, cancelled=True)))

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
        _replace(self.parent, raw, self.raw, confirmation=True)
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

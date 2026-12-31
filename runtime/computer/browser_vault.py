"""Private host storage for one opaque, already encrypted browser profile."""

from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re

from browser_checkpoint import _check, _folder
from browser_origin import parse_origin


# Salt, GCM nonce and tag, then at least one byte of ciphertext.
_MIN = 16 + 12 + 16 + 1
_MAX = 16 + 16 * 1024 * 1024
_STALE = "Browser profile storage changed. Close this session and review it again."


def _version(info):
    _check(info)
    # OS metadata services can update xattrs on the empty lock. Its security
    # depends on the pinned inode, checked ownership, permissions and zero size.
    changed = info.st_ctime_ns if info.st_size else 0
    return info.st_dev, info.st_ino, changed, info.st_mtime_ns, info.st_size


def _entry(folder, name):
    try:
        return _version(os.stat(name, dir_fd=folder, follow_symlinks=False))
    except FileNotFoundError:
        return None


def _validate_size(size):
    if not _MIN <= size <= _MAX:
        raise ValueError("Invalid encrypted browser profile size.")


class ProfileVault:
    """Hold the same advisory lock from before restore until the browser exits.

    The caller authenticates the ciphertext against scope before using it.
    Never unlink the empty lock file, even on forget. Another process could
    otherwise take a lock on a different inode while this one is still held.
    """

    def __init__(self, directory: Path, tenant: str, origin: str, name: str):
        if (type(origin) is not str or parse_origin(origin, checkpoint=True) != origin
                or type(tenant) is not str or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", tenant)
                or type(name) is not str or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", name)):
            raise ValueError("Expected a tenant, canonical HTTPS site and browser profile name.")
        self._directory = directory.absolute()
        self._user = os.getuid()
        self._checkout = Path.cwd()
        identity = ["browser-profile-v1", self._user, str(self._checkout), tenant, origin, name]
        self.scope = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
        self._record = self.scope + ".vault"
        self._pending = self.scope + ".pending"
        self._lock = self.scope + ".lock"
        self._resources = None

    def __enter__(self):
        if self._resources is not None:
            raise ValueError("Browser profile already in use.")
        with ExitStack() as stack:
            self._folder = stack.enter_context(_folder(self._directory, create=True))
            prior = _entry(self._folder, self._lock)
            flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
            if prior is None:
                flags |= os.O_CREAT | os.O_EXCL
            fd = os.open(self._lock, flags, 0o600, dir_fd=self._folder)
            stack.callback(os.close, fd)
            self._locked = _version(os.fstat(fd))
            if self._locked[-1] or (prior is not None and prior != self._locked):
                raise ValueError("Invalid browser profile lock.")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._pid = os.getpid()
            self._verify_lock()
            self._expected = _entry(self._folder, self._record)
            self._digest = None
            self._interrupted = _entry(self._folder, self._pending)
            self._resources = stack.pop_all()
        return self

    def __exit__(self, *exc):
        resources, self._resources = self._resources, None
        resources.close()

    def _verify_lock(self):
        if self._pid != os.getpid() or self._user != os.getuid() or self._checkout != Path.cwd():
            raise ValueError(_STALE)
        # Reopen by path to detect directory replacement. All actual reads and
        # writes stay relative to the original, pinned directory descriptor.
        with _folder(self._directory, create=False) as current:
            if (not os.path.samestat(os.fstat(current), os.fstat(self._folder))
                    or _entry(current, self._lock) != self._locked):
                raise ValueError(_STALE)

    def _check_record(self):
        current = _entry(self._folder, self._record)
        if current == self._expected:
            return
        # A metadata-only update is also possible after a successful save.
        # Only accept a new ctime for the same inode and identical ciphertext.
        prior = self._expected
        if (not current or not prior or self._digest is None or current[:2] != prior[:2]
                or current[3:] != prior[3:] or hashlib.sha256(self._load(current)).digest() != self._digest):
            raise ValueError(_STALE)
        self._expected = current

    def check(self):
        if self._resources is None:
            raise ValueError("Browser profile is not locked.")
        self._verify_lock()
        self._check_record()
        if _entry(self._folder, self._pending) != self._interrupted:
            raise ValueError(_STALE)

    def _ready(self):
        self.check()
        if self._interrupted is not None:
            raise ValueError("Interrupted browser profile save. Forget the profile before reuse.")
        if self._expected is not None:
            _validate_size(self._expected[-1])

    def _load(self, version):
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(self._record, flags, dir_fd=self._folder)
        with os.fdopen(fd, "rb") as stream:
            if _version(os.fstat(fd)) != version:
                raise ValueError(_STALE)
            raw = stream.read(version[-1] + 1)
            if len(raw) != version[-1] or _version(os.fstat(fd)) != version:
                raise ValueError(_STALE)
        if _entry(self._folder, self._record) != version:
            raise ValueError(_STALE)
        return raw

    def read(self) -> bytes | None:
        self._ready()
        if self._expected is None:
            return None
        raw = self._load(self._expected)
        self._digest = hashlib.sha256(raw).digest()
        self.check()
        return raw

    def save(self, data: bytes):
        self._ready()
        if type(data) is not bytes:
            raise ValueError("Expected encrypted browser profile bytes.")
        _validate_size(len(data))
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        fd = os.open(self._pending, flags, 0o600, dir_fd=self._folder)
        with os.fdopen(fd, "wb") as stream:
            created = os.fstat(fd)
            _check(created)
            try:
                stream.write(data)
                stream.flush()
                os.fsync(fd)
                self._verify_lock()
                sealed = _version(os.fstat(fd))
                self._check_record()
                if sealed[-1] != len(data) or _entry(self._folder, self._pending) != sealed:
                    raise ValueError(_STALE)
                os.replace(self._pending, self._record, src_dir_fd=self._folder, dst_dir_fd=self._folder)
                os.fsync(self._folder)
                self._expected = _version(os.fstat(fd))
                self._digest = hashlib.sha256(data).digest()
                self.check()
            except BaseException:
                # A replacement pending file belongs to someone else.
                pending = _entry(self._folder, self._pending)
                if pending is not None and pending[:2] == (created.st_dev, created.st_ino):
                    os.unlink(self._pending, dir_fd=self._folder)
                raise

    def forget(self) -> bool:
        """Offline deletion requires neither successful decryption nor valid contents."""
        self.check()
        if self._expected is None and self._interrupted is None:
            return False
        if self._expected is not None:
            os.unlink(self._record, dir_fd=self._folder)
            self._expected = None
        if self._interrupted is not None:
            self.check()
            os.unlink(self._pending, dir_fd=self._folder)
            self._interrupted = None
        os.fsync(self._folder)
        self.check()
        return True

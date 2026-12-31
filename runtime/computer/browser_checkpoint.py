"""Private host-side storage for one reviewed page position, never a browser profile."""

from contextlib import contextmanager, suppress
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat


_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_ORIGIN = re.compile(r"https://(?:" + _LABEL + r"\.)+[a-z]{2,63}")
_SEGMENT = re.compile(r"[A-Za-z0-9._~-]+")
_LIMIT = 2048


def _check(info, directory=False):
    mode = stat.S_IFDIR | 0o700 if directory else stat.S_IFREG | 0o600
    if (info.st_uid != os.getuid() or info.st_mode != mode
            or (not directory and info.st_nlink != 1)):
        raise ValueError("Checkpoint storage must be private and owned by this user.")


@contextmanager
def _folder(path, create):
    # Pin every component so a renamed directory cannot redirect later operations.
    fd = None
    try:
        for index, name in enumerate(path.parts):
            if name == "..":
                raise ValueError("Invalid checkpoint directory.")
            if create and index == len(path.parts) - 1:
                with suppress(FileExistsError):
                    os.mkdir(name, 0o700, dir_fd=fd)
            previous = fd
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=previous)
            if previous is not None:
                os.close(previous)
        _check(os.fstat(fd), directory=True)
        yield fd
    finally:
        if fd is not None:
            os.close(fd)


class Checkpoint:
    def __init__(self, directory: Path, tenant: str, origin: str):
        if (type(origin) is not str or len(origin) > len("https://") + 253 or not _ORIGIN.fullmatch(origin)
                or type(tenant) is not str or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", tenant)):
            raise ValueError("Expected a tenant and one canonical HTTPS origin.")
        self.directory = directory.absolute()
        self.origin = origin
        scope = json.dumps([os.getuid(), tenant, origin, str(Path.cwd())])
        self.scope = hashlib.sha256(scope.encode()).hexdigest()
        self.name = self.scope + ".json"
        self.pending = "." + self.scope + ".pending"

    def validate(self, position):
        if type(position) is not dict or position.keys() != {"url", "top"}:
            raise ValueError("Expected only a page URL and scroll position.")
        url, top = position["url"], position["top"]
        if (type(top) is not int or not 0 <= top <= 10_000_000 or type(url) is not str
                or len(url) > 1024 or not url.startswith(self.origin + "/")):
            raise ValueError("Invalid page position for this origin.")
        path = url[len(self.origin):]
        if path != "/":
            parts = path[1:].removesuffix("/").split("/")
            if any(part in (".", "..") or not _SEGMENT.fullmatch(part) for part in parts):
                raise ValueError("Checkpoint requires a plain path without a query or fragment.")
        return {"url": url, "top": top}

    def _encode(self, position):
        record = {"scope": self.scope, "position": self.validate(position)}
        return json.dumps(record, separators=(",", ":")).encode("ascii")

    def _read(self, folder):
        _check(os.stat(self.name, dir_fd=folder, follow_symlinks=False))
        fd = os.open(self.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            _check(info)
            raw = stream.read(_LIMIT + 1)
        if len(raw) > _LIMIT or len(raw) != info.st_size:
            raise ValueError("Invalid checkpoint size.")
        try:
            position = json.loads(raw.decode("ascii"))["position"]
            # Exact encoding rejects duplicate fields, extra data and copied scopes.
            if raw != self._encode(position):
                raise ValueError()
        except (ValueError, KeyError, TypeError, RecursionError):
            raise ValueError("Invalid checkpoint for this pairing.") from None
        return position

    def read(self):
        try:
            with _folder(self.directory, create=False) as folder:
                return self._read(folder)
        except FileNotFoundError:
            return None

    def _compare(self, folder, expected):
        try:
            current = self._read(folder)
        except FileNotFoundError:
            current = None
        if current != expected:
            raise ValueError("The reviewed checkpoint changed.")

    def save(self, position, *, expected=None):
        raw = self._encode(position)
        with _folder(self.directory, create=True) as folder:
            # Serialize publishers and deletion. An interrupted write stays
            # addressable by this pairing's forget operation after a restart.
            fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._compare(folder, expected)
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
            fd = os.open(self.pending, flags, 0o600, dir_fd=folder)
            try:
                with os.fdopen(fd, "wb") as stream:
                    _check(os.fstat(fd))
                    stream.write(raw)
                    stream.flush()
                    os.fsync(fd)
                os.replace(self.pending, self.name, src_dir_fd=folder, dst_dir_fd=folder)
            except BaseException:
                with suppress(FileNotFoundError):
                    os.unlink(self.pending, dir_fd=folder)
                raise
            os.fsync(folder)

    def forget(self, *, expected=None):
        try:
            with _folder(self.directory, create=False) as folder:
                fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if expected is not None:
                    self._compare(folder, expected)
                removed = False
                # Corrupt files are deletable without parsing their contents.
                for name in (self.pending, self.name):
                    with suppress(FileNotFoundError):
                        _check(os.stat(name, dir_fd=folder, follow_symlinks=False))
                        os.unlink(name, dir_fd=folder)
                        removed = True
                if removed:
                    os.fsync(folder)
                return removed
        except FileNotFoundError:
            return False

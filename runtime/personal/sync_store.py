"""Private, descriptor-relative JSON records and process leases for one source."""

from contextlib import contextmanager, suppress
import fcntl
import json
import math
import os
from pathlib import Path
import re
import stat

from .client import Problem


_LIMIT = 16 * 1024
_FLAGS = os.O_NOFOLLOW | os.O_NONBLOCK


@contextmanager
def _protect():
    # Parser errors can contain credentials. Filesystem errors can include paths.
    try:
        yield
    except (OSError, ValueError, TypeError, RecursionError, OverflowError):
        raise Problem("Check the private sync directory and its JSON files.") from None


def _check(info, directory=False):
    mode = stat.S_IFDIR | 0o700 if directory else stat.S_IFREG | 0o600
    if info.st_uid != os.getuid() or info.st_mode != mode or (not directory and info.st_nlink != 1):
        raise Problem("Sync requires an owned 0700 directory and single-link 0600 files.")


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise Problem("Duplicate field in sync file.")
    return result


def _validate(value):
    if type(value) is dict:
        for key, child in value.items():
            if type(key) is not str:
                raise Problem("Invalid sync field.")
            key.encode()
            _validate(child)
    elif type(value) is list:
        for item in value:
            _validate(item)
    elif type(value) is str:
        value.encode()
    elif type(value) is float and math.isfinite(value):
        return
    elif value is not None and type(value) not in (int, bool):
        raise Problem("Invalid sync value.")


def _record(value):
    if type(value) is not dict:
        raise Problem("Expected a JSON object in the sync file.")
    _validate(value)
    return value


class Store:
    def __init__(self, path):
        self._path = path
        self._fd = None

    def __enter__(self):
        with _protect():
            parts = Path(self._path).parts
            if self._fd is not None or len(parts) < 2 or parts[0] != "/" or ".." in parts:
                raise Problem("Use an absolute private sync directory without links.")
            fd = None
            try:
                # Pin each component, including intermediate directories.
                for part in parts:
                    previous = fd
                    fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | _FLAGS, dir_fd=previous)
                    if previous is not None:
                        os.close(previous)
                _check(os.fstat(fd), directory=True)
                self._fd = fd
                return self
            finally:
                if fd is not None and self._fd is None:
                    os.close(fd)

    def __exit__(self, *exc):
        with _protect():
            fd, self._fd = self._fd, None
            os.close(fd)

    def identity(self):
        with _protect():
            info = os.fstat(self._fd)
            _check(info, directory=True)
            return info

    def location(self):
        with Store(self._path) as current:
            if not os.path.samestat(self.identity(), current.identity()):
                raise Problem("The private sync directory changed.")
        return Path(self._path)

    def _folder(self, name, lock=False):
        if self._fd is None:
            raise Problem("Open the sync directory first.")
        _check(os.fstat(self._fd), directory=True)
        if lock:
            if name not in ("worker.lock", "control.lock"):
                raise Problem("Invalid sync lock name.")
        elif not re.fullmatch(r"[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)*\.json", name):
            raise Problem("Invalid sync file name.")
        return self._fd

    @staticmethod
    def _exists(folder, name):
        # Check before opening special files. Check the actual descriptor again
        # on open to cover replacements between stat and open.
        try:
            info = os.stat(name, dir_fd=folder, follow_symlinks=False)
        except FileNotFoundError:
            return False
        _check(info)
        return True

    def read(self, name, optional=False):
        with _protect():
            folder = self._folder(name)
            if not self._exists(folder, name):
                if optional:
                    return None
                raise Problem("A required sync file is missing.")
            fd = os.open(name, os.O_RDONLY | _FLAGS, dir_fd=folder)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(fd)
                _check(info)
                raw = stream.read(_LIMIT + 1)
            if len(raw) != info.st_size or len(raw) > _LIMIT:
                raise Problem("Sync file changed or exceeds 16 KiB.")
            return _record(json.loads(raw.decode("utf-8"), object_pairs_hook=_unique))

    @contextmanager
    def _update(self, name):
        # Serialize publication and cleanup of interrupted writes. A restart
        # never promotes a pending credential, even if its JSON is complete.
        folder = self._folder(name)
        pending = "." + name + ".pending"
        fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            self._exists(folder, name)
            if self._exists(folder, pending):
                os.unlink(pending, dir_fd=folder)
                os.fsync(folder)
            yield folder, pending
        finally:
            fcntl.flock(folder, fcntl.LOCK_UN)

    def write(self, name, data):
        with _protect():
            raw = json.dumps(_record(data), ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
            if len(raw) > _LIMIT:
                raise Problem("Sync file exceeds 16 KiB.")
            with self._update(name) as (folder, pending):
                flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | _FLAGS
                fd = os.open(pending, flags, 0o600, dir_fd=folder)
                try:
                    with os.fdopen(fd, "wb") as stream:
                        _check(os.fstat(fd))
                        stream.write(raw)
                        stream.flush()
                        os.fsync(fd)
                    os.replace(pending, name, src_dir_fd=folder, dst_dir_fd=folder)
                except BaseException:
                    with suppress(FileNotFoundError):
                        os.unlink(pending, dir_fd=folder)
                    raise
                os.fsync(folder)

    def delete(self, name):
        with _protect(), self._update(name) as (folder, _):
            with suppress(FileNotFoundError):
                os.unlink(name, dir_fd=folder)
                os.fsync(folder)

    @contextmanager
    def lock(self, name):
        with _protect():
            folder = self._folder(name, lock=True)
            self._exists(folder, name)
            fd = os.open(name, os.O_RDWR | os.O_CREAT | _FLAGS, 0o600, dir_fd=folder)
        try:
            with _protect():
                _check(os.fstat(fd))
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    raise Problem("Another sync operation is running.") from None
            yield
        finally:
            with _protect():
                os.close(fd)

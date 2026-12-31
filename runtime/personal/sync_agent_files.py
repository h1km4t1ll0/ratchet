"""One private plist under the current user's Library/LaunchAgents."""

from contextlib import contextmanager, ExitStack
import fcntl
import os
from pathlib import Path
import re
import secrets
import stat

from .client import Problem


_LIMIT = 64 * 1024
_FLAGS = os.O_NOFOLLOW | os.O_NONBLOCK
_CHANGED = "The LaunchAgent directory or file changed. Check it before continuing."


@contextmanager
def _protect():
    try:
        yield
    except (OSError, ValueError, RuntimeError, NotImplementedError):
        raise Problem("Check the local LaunchAgents directory, plist and permissions.") from None


def _directory(fd):
    info = os.fstat(fd)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise Problem("Use an owner-controlled home, Library and LaunchAgents directory.")
    return info


def _open_tree(home, stack, create):
    # Pin every component without resolving a symlink, including above home.
    parent = None
    managed = []
    for index, name in enumerate((*home.parts, "Library", "LaunchAgents")):
        try:
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | _FLAGS, dir_fd=parent)
        except FileNotFoundError:
            if index < len(home.parts):
                raise
            if not create:
                break
            os.mkdir(name, 0o700, dir_fd=parent)
            os.fsync(parent)
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | _FLAGS, dir_fd=parent)
        stack.callback(os.close, fd)
        if index >= len(home.parts) - 1:
            _directory(fd)
            managed.append(fd)
        parent = fd
    return managed


def _private(info):
    if (info.st_uid != os.getuid() or info.st_mode != stat.S_IFREG | 0o600 or info.st_nlink != 1
            or not 0 < info.st_size <= _LIMIT):
        raise Problem("Expected an owned, single-link 0600 LaunchAgent plist.")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _validate(data):
    if type(data) is not bytes or not 0 < len(data) <= _LIMIT:
        raise Problem("Expected a non-empty LaunchAgent definition up to 64 KiB.")


class AgentFile:
    def __init__(self, label, *, create=False):
        if type(label) is not str or not re.fullmatch(r"local\.ratchet\.sync\.[0-9a-f]{16}", label):
            raise Problem("Invalid sync agent label.")
        with _protect():
            self._home = Path.home()
        if (self._home.anchor != "/" or len(self._home.parts) < 2 or ".." in self._home.parts
                or not str(self._home).isprintable()):
            raise Problem("Use an absolute home directory without symbolic links.")
        self._name = label + ".plist"
        self.path = self._home / "Library" / "LaunchAgents" / self._name
        self._create = create
        self._stack = None

    def __enter__(self):
        if self._stack is not None:
            raise Problem("LaunchAgent directory already open.")
        with _protect(), ExitStack() as stack:
            self._tree = _open_tree(self._home, stack, self._create)
            self._stack = stack.pop_all()
        return self

    def __exit__(self, *exc):
        with _protect():
            stack, self._stack = self._stack, None
            stack.close()

    def recheck(self):
        with _protect(), ExitStack() as stack:
            if self._stack is None or Path.home() != self._home:
                raise Problem(_CHANGED)
            current = _open_tree(self._home, stack, False)
            if (len(current) != len(self._tree)
                    or any(not os.path.samestat(_directory(a), _directory(b)) for a, b in zip(self._tree, current))):
                raise Problem(_CHANGED)

    @contextmanager
    def _mutation(self):
        if not self._create:
            raise Problem("Open the LaunchAgent directory for changes first.")
        with _protect():
            self.recheck()
            folder = self._tree[-1]
            fcntl.flock(folder, fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                yield folder
                os.fsync(folder)
                self.recheck()
            finally:
                fcntl.flock(folder, fcntl.LOCK_UN)

    def _read(self):
        self.recheck()
        if len(self._tree) < 3:
            return None
        folder = self._tree[-1]
        try:
            info = os.stat(self._name, dir_fd=folder, follow_symlinks=False)
        except FileNotFoundError:
            return None
        # Reject special files before opening and validate the actual descriptor.
        identity = _private(info)
        fd = os.open(self._name, os.O_RDONLY | _FLAGS, dir_fd=folder)
        with os.fdopen(fd, "rb") as stream:
            opened = os.fstat(fd)
            if _private(opened) != identity:
                raise Problem(_CHANGED)
            raw = stream.read(_LIMIT + 1)
            after = os.fstat(fd)
            if len(raw) != info.st_size or _private(after) != identity:
                raise Problem(_CHANGED)
        self.recheck()
        return raw, identity, (info.st_ctime_ns, opened.st_ctime_ns, after.st_ctime_ns)

    def read(self) -> bytes | None:
        # Extended attributes can advance ctime without changing the plist.
        # Allow one stable reread of the same inode and exact bytes only.
        previous = None
        with _protect():
            for _ in range(2):
                snapshot = self._read()
                if previous is not None and (snapshot is None or snapshot[:2] != previous):
                    raise Problem(_CHANGED)
                if snapshot is None:
                    return None
                raw, identity, times = snapshot
                current = os.stat(self._name, dir_fd=self._tree[-1], follow_symlinks=False)
                if _private(current) != identity:
                    raise Problem(_CHANGED)
                if all(t == current.st_ctime_ns for t in times):
                    return raw
                previous = raw, identity
            raise Problem(_CHANGED)

    def create(self, data: bytes):
        _validate(data)
        with self._mutation() as folder:
            if self.read() is not None:
                raise Problem("A LaunchAgent file already exists. Review it before continuing.")
            # A hidden, non-plist staging file keeps incomplete data out of
            # launchd. linkat publishes a complete file without replacing one.
            pending = ".ratchet-" + secrets.token_hex(16) + ".pending"
            fd = os.open(pending, os.O_RDWR | os.O_CREAT | os.O_EXCL | _FLAGS, 0o600, dir_fd=folder)
            with os.fdopen(fd, "w+b") as output:
                try:
                    output.write(data)
                    output.flush()
                    os.fsync(fd)
                    output.seek(0)
                    self.recheck()
                    if (output.read(_LIMIT + 1) != data or _private(os.fstat(fd)) !=
                            _private(os.stat(pending, dir_fd=folder, follow_symlinks=False))):
                        raise Problem(_CHANGED)
                    os.link(pending, self._name, src_dir_fd=folder, dst_dir_fd=folder, follow_symlinks=False)
                finally:
                    if os.path.samestat(os.fstat(fd), os.stat(pending, dir_fd=folder, follow_symlinks=False)):
                        os.unlink(pending, dir_fd=folder)
            if self.read() != data:
                raise Problem(_CHANGED)

    def remove(self, expected: bytes):
        _validate(expected)
        with self._mutation() as folder:
            if self.read() != expected:
                raise Problem(_CHANGED)
            os.unlink(self._name, dir_fd=folder)

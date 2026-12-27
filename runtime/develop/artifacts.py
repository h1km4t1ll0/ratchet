"""Private files in the local development run directory."""

from contextlib import contextmanager
import os
import re
import stat
import tempfile


DRAFT = re.compile(r"draft-[a-zA-Z0-9_-]{1,64}")


@contextmanager
def directory(path, parent=None):
    """Pin each component. A replaced directory cannot redirect a later open."""
    fd = None
    try:
        for name in path.parts:
            if name == "..":
                raise ValueError("Invalid draft path.")
            previous = fd
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                         dir_fd=parent if previous is None else previous)
            if previous is not None:
                os.close(previous)
        yield fd
    finally:
        if fd is not None:
            os.close(fd)


def read_private(folder, name, limit):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit
                or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError("Expected a bounded private draft file.")
        raw = stream.read(limit + 1)
        if len(raw) != info.st_size:
            raise ValueError("The draft file changed while reading it.")
        return raw


def save_private(path, data):
    """Publish a complete file, even if a run is cancelled during the write."""
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(data)
    os.replace(out.name, path)

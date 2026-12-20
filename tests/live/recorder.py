"""Small, offline-replayable snapshots of synthetic benchmark workspaces."""

from contextlib import contextmanager
import hashlib
import os
import stat

from cases import cases, grade_files, outputs, workspace


@contextmanager
def _opened(path, flags, parent=None):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | flags, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def _read(directory, name):
    with _opened(name, os.O_NONBLOCK, directory) as fd:
        info = os.fstat(fd)
        # Reject links, devices and pipes. Cap reads even if a file grows.
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 131072:
            raise ValueError("Unexpected file")
        with os.fdopen(fd, "rb", closefd=False) as source:
            data = source.read(131073)
        if len(data) != info.st_size:
            raise ValueError("Unstable file")
        return data


def _hashes(files):
    return {name: hashlib.sha256(files[name]).hexdigest() for name in sorted(files)}


def _capture(case, root, changed):
    """Project only known fixture names. Partial evidence never earns a pass."""
    if case not in cases:
        raise ValueError("Unknown task")
    original = {name: text.encode("utf-8") for name, text in workspace(case, changed).items()}
    targets = outputs(case) | {"maintenance": {"service.ini"}, "release": {"package.json"}}.get(case, set())
    try:
        with _opened(root, os.O_DIRECTORY) as directory:
            names = set(os.listdir(directory))
            if not set(original) <= names <= set(original) | targets:
                return None, None
            final = {name: _read(directory, name) for name in sorted(names)}
        delta = {}
        for name, data in final.items():
            if original.get(name) == data:
                continue
            if name not in targets or len(data) > 8192:
                return None, None
            delta[name] = data.decode("utf-8")
        return final, {"inputs_sha256": _hashes(original), "files_sha256": _hashes(final), "changes": delta}
    except (OSError, ValueError):
        return None, None


def snapshot(case, root, changed):
    """A stopped turn can have evidence, but never a grade."""
    return _capture(case, root, changed)[1]


def assess(case, answer, root, changed=False):
    final, record = _capture(case, root, changed)
    passed = final is not None and grade_files(case, answer, final, changed)
    return {"snapshot": record, "ok": passed}


def grade(case, answer, root, changed=False):
    return assess(case, answer, root, changed)["ok"]

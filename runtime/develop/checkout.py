"""Host-owned, single-use source checkout for a local Hex draft."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile


_SOURCE = re.compile(r"src/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.rt")
_PRIVATE = re.compile(r"(?:^|[/_-])(?:secrets?|credentials?|passwords?|keys?|tokens?)(?:[/_.-]|$)", re.I)
_CREDENTIAL = re.compile(
    r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|"
    r"\b(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{20,}|\bAKIA[A-Z0-9]{16}\b"
)
_FILE_BYTES = 65536
_ENV = {
    "PATH": "/usr/bin:/bin", "LC_ALL": "C",
    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_ATTR_NOSYSTEM": "1",
    "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "",
    "GIT_OPTIONAL_LOCKS": "0", "GIT_AUTHOR_NAME": "Hex", "GIT_COMMITTER_NAME": "Hex",
    "GIT_AUTHOR_EMAIL": "hex@localhost.invalid", "GIT_COMMITTER_EMAIL": "hex@localhost.invalid",
}


def _git(directory, *args, data=b""):
    command = ["git", "--no-pager", "--no-replace-objects", "-c", "core.hooksPath=/dev/null",
               "-c", "core.fsmonitor=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0",
               "-c", "core.attributesFile=/dev/null", *args]
    try:
        return subprocess.run(command, cwd=directory, env=_ENV, input=data, capture_output=True,
                              check=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise ValueError(f"Local Git operation failed ({args[0]}).") from error


def line_counts(path, base, files, reviewed):
    """Return only line counts in scope order for the exact reviewed patch."""
    try:
        raw = _git(path, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames",
                   "--numstat", "-z", "--patch", base, "--", *files)
        stats, separator, patch = raw.partition(b"\0\0")
        if not separator or patch != reviewed.encode():
            return None
        rows = {}
        for record in stats.decode().split("\0"):
            added, removed, name = record.split("\t")
            if name in rows or name not in files or not added.isdecimal() or not removed.isdecimal():
                return None
            rows[name] = [int(added), int(removed)]
        return [rows.get(name, [0, 0]) for name in files]
    except ValueError:
        # A missing optional preview never changes the verification result.
        return None


def _head(root):
    if Path(os.fsdecode(_git(root, "rev-parse", "--show-toplevel").rstrip(b"\n"))) != root:
        raise ValueError("Expected the repository root.")
    return _git(root, "rev-parse", "--verify", "HEAD^{commit}").decode().strip()


def _snapshot(root, base, files):
    """Pack exactly this commit and its trees and blobs, without the source config or history."""
    tree = _git(root, "rev-parse", base + "^{tree}").strip()
    objects = {base.encode(): None, tree: None}
    modes = {}
    seen = set()
    size = 0
    for row in _git(root, "ls-tree", "-rltz", "--full-tree", base).split(b"\0")[:-1]:
        record, raw = row.split(b"\t", 1)
        mode, _, oid, length = record.split()
        name = raw.decode()
        key = name.casefold()
        if (key in seen or not name.isprintable() or "\\" in name
                or any(piece in ("", ".", "..", ".git") for piece in key.split("/"))):
            raise ValueError("Unsafe path in committed tree.")
        seen.add(key)
        objects[oid] = None
        if mode == b"040000":
            continue
        if mode not in (b"100644", b"100755"):
            raise ValueError("Only ordinary files are permitted in a draft.")
        size += int(length)
        if size > 128 * 1024 * 1024:
            raise ValueError("Checkout exceeds the size limit.")
        if name in files:
            if int(length) > _FILE_BYTES:
                raise ValueError("Source file exceeds the size limit.")
            modes[name] = mode.decode()
    if set(modes) != set(files):
        raise ValueError("Every requested source must exist at HEAD.")
    pack = _git(root, "pack-objects", "--stdout", data=b"\n".join(objects) + b"\n")
    return modes, pack


def _populate(path, base, branch, pack):
    algorithm = "sha256" if len(base) == 64 else "sha1"
    # Keep index refreshes private even when a reviewer runs git status from
    # a shell with a less restrictive umask than the development command.
    _git(path, "init", "--template=", "--shared=0600", "-b", branch, "--object-format=" + algorithm)
    _git(path, "config", "core.hooksPath", os.devnull)
    git_dir = path / ".git"
    (git_dir / "shallow").write_text(base + "\n")
    (git_dir / "info").mkdir(exist_ok=True)
    # Override even nested .gitattributes so checkout and diff use literal committed bytes.
    (git_dir / "info/attributes").write_text("* -filter -text -crlf -ident !eol !working-tree-encoding !diff\n")
    _git(path, "index-pack", "--stdin", data=pack)
    _git(path, "update-ref", "refs/heads/" + branch, base)
    _git(path, "read-tree", base)
    _git(path, "checkout-index", "-a")


def _manifest(root):
    """Check all paths, including ignored files and Git metadata, before trusting local Git."""
    if root.resolve() != root or not root.is_dir():
        raise ValueError("Checkout path changed.")
    result = {}

    def visit(directory):
        for path in directory.iterdir():
            name = path.relative_to(root).as_posix()
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                result[name] = (info.st_mode, None)
                visit(path)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 256 * 1024 * 1024:
                # Git can refresh index stat data. Check index entries separately.
                digest = None if name == ".git/index" else hashlib.sha256(path.read_bytes()).digest()
                result[name] = (info.st_mode, digest)
            else:
                raise ValueError("Unexpected link or special file.")

    visit(root)
    return result


def _text(value):
    if (not isinstance(value, str) or len(value) > _FILE_BYTES or len(value.encode()) > _FILE_BYTES
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", value) or _CREDENTIAL.search(value)):
        raise ValueError("Expected bounded UTF-8 source text.")
    return value


def _changes(current, edits):
    if not isinstance(edits, list) or not 1 <= len(edits) <= 32:
        raise ValueError("Expected one to 32 literal edits.")
    spans = {}
    size = 0
    for edit in edits:
        if not isinstance(edit, dict) or set(edit) != {"path", "old", "input"}:
            raise ValueError("Expected only path, old and input.")
        name = edit["path"]
        if not isinstance(name, str) or name not in current:
            raise ValueError("Edit outside the selected sources.")
        old, new = _text(edit["old"]), _text(edit["input"])
        size += len(old.encode()) + len(new.encode())
        if not old or old == new or size > 2 * _FILE_BYTES:
            raise ValueError("Expected a bounded, nonempty change.")
        text = current[name]
        start = text.find(old)
        if start < 0 or text.find(old, start + 1) >= 0:
            raise ValueError("Literal edit must match exactly once.")
        spans.setdefault(name, []).append((start, start + len(old), new))

    changed = {}
    for name, replacements in spans.items():
        text = current[name]
        end = len(text)
        for start, stop, new in sorted(replacements, reverse=True):
            if stop > end:
                raise ValueError("Overlapping edits.")
            text = text[:start] + new + text[stop:]
            end = start
        if text == current[name] or len(text.splitlines()) > 500:
            raise ValueError("Expected a changed source within the 500-line limit.")
        changed[name] = _text(text)
    return changed


def _install(root, changed):
    """Prepare every replacement first, retaining originals until the batch succeeds."""
    with tempfile.TemporaryDirectory(dir=root / ".git") as scratch:
        replacements = []
        for i, (name, text) in enumerate(changed.items()):
            target = root / name
            before, after = Path(scratch) / f"old{i}", Path(scratch) / f"new{i}"
            shutil.copy2(target, before)
            after.write_bytes(text.encode())
            after.chmod(stat.S_IMODE(target.stat().st_mode))
            replacements.append((target, before, after))
        installed = []
        try:
            for target, before, after in replacements:
                os.replace(after, target)
                installed.append((target, before))
        except BaseException:
            for target, before in reversed(installed):
                os.replace(before, target)
            raise


class Checkout:
    """A private local branch with one pinned base and an immutable allowlist."""

    def __init__(self, root: Path, run: Path, files: list[str]):
        if (not isinstance(files, list) or not 1 <= len(files) <= 8
                or any(not isinstance(f, str) or not _SOURCE.fullmatch(f) or _PRIVATE.search(f) for f in files)
                or len(set(files)) != len(files)):
            raise ValueError("Select one to eight distinct public src/*.rt files.")
        self._files = tuple(files)
        self._root = root.resolve()
        if (run.is_symlink() or not run.is_dir() or any(run.iterdir())
                or ".git" in run.resolve().as_posix().casefold().split("/")
                or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}", run.name)):
            raise ValueError("Expected a new empty run directory with a safe name.")
        self.path = run.resolve() / "checkout"
        self.branch = "hex/" + run.name
        self.base = _head(self._root)
        self._modes, pack = _snapshot(self._root, self.base, self._files)
        self.path.mkdir(mode=0o700)
        try:
            _populate(self.path, self.base, self.branch, pack)
            self._expected = _manifest(self.path)
            self._index = self._entries()
            self._current = {f: _text((self.path / f).read_bytes().decode()) for f in self._files}
            self._original = self._current.copy()
            self._committed = False
        except BaseException:
            shutil.rmtree(self.path)
            raise

    @property
    def files(self) -> list[str]:
        return list(self._files)

    def _entries(self):
        return _git(self.path, "ls-files", "-v", "--stage", "-z")

    def check_base(self):
        if _head(self._root) != self.base:
            raise ValueError("Source HEAD changed.")

    def _check(self):
        self.check_base()
        if _manifest(self.path) != self._expected or self._entries() != self._index:
            raise ValueError("Unexpected checkout changes.")

    def sources(self) -> dict[str, str]:
        self._check()
        return self._current.copy()

    def preview(self, edits) -> str:
        """Derive a reviewed diff without trusting the checkout exposed during research."""
        self.check_base()
        with tempfile.TemporaryDirectory(prefix="preview-", dir=self.path.parent) as tmp:
            clean = Checkout(self._root, Path(tmp), self.files)
            if clean.base != self.base or clean.sources() != self._original:
                raise ValueError("Source revision changed during research.")
            clean.apply(edits)
            return clean.diff()

    def apply(self, edits):
        if self._committed:
            raise ValueError("Draft already committed.")
        changed = _changes(self._current, edits)
        self._check()
        _install(self.path, changed)
        for name, text in changed.items():
            self._expected[name] = (self._expected[name][0], hashlib.sha256(text.encode()).digest())
        self._current.update(changed)

    def diff(self) -> str:
        self._check()
        return _git(self.path, "diff", "--no-ext-diff", "--no-textconv", "--no-color",
                    "--no-renames", self.base, "--", *self._files).decode()

    def commit(self, title: str) -> str:
        if self._committed or self._current == self._original:
            raise ValueError("No uncommitted draft.")
        if not isinstance(title, str) or not title.strip() or not title.isprintable() or len(title.encode()) > 200:
            raise ValueError("Expected a short, single-line title.")
        self._check()
        # Stage only the exact authorized bytes without filters, hooks, or porcelain.
        _git(self.path, "read-tree", self.base)
        for name, text in self._current.items():
            if text != self._original[name]:
                oid = _git(self.path, "hash-object", "-w", "--no-filters", "--stdin", data=text.encode())
                _git(self.path, "update-index", "--cacheinfo", self._modes[name], oid.decode().strip(), name)
        tree = _git(self.path, "write-tree").decode().strip()
        tip = _git(self.path, "commit-tree", tree, "-p", self.base, data=(title + "\n").encode()).decode().strip()
        self.check_base()
        _git(self.path, "update-ref", "refs/heads/" + self.branch, tip, self.base)
        self._committed = True
        self._expected = _manifest(self.path)
        self._index = self._entries()
        return tip

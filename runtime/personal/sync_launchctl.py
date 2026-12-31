"""Small launchd boundary. No shell, environment dump, global job or user-supplied target."""

import os
from pathlib import Path
import re
import subprocess
import sys

from .client import Problem


_LABEL = re.compile(r"local\.ratchet\.sync\.[0-9a-f]{16}")
_UNCONFIRMED = "Could not verify the macOS login job. Check background status in your desktop session."


def domain():
    if sys.platform != "darwin" or os.getuid() == 0 or os.geteuid() != os.getuid():
        raise Problem("Use your regular macOS login for background sync. See CONNECTIONS.md for Linux.")
    return "gui/" + str(os.getuid())


def _run(*args):
    try:
        # Never pass the worker's environment or print launchctl output. A job
        # report can contain environment variables and arguments from other apps.
        return subprocess.run(["/bin/launchctl", *args], input=b"", capture_output=True, timeout=5,
                              check=False, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError, ValueError):
        raise Problem(_UNCONFIRMED) from None


def _parse(raw, target):
    # print is a diagnostic display, not a versioned API. Reject unfamiliar
    # layouts rather than guessing which registration would be removed.
    if len(raw) > 131072:
        raise Problem(_UNCONFIRMED)
    try:
        lines = raw.decode("utf-8").splitlines()
    except UnicodeError:
        raise Problem(_UNCONFIRMED) from None
    if not lines or lines[0] != target + " = {" or lines[-1] != "}":
        raise Problem(_UNCONFIRMED)
    fields = {}
    args = []
    reading = False
    indent = None
    for line in lines[1:-1]:
        if not line.strip():
            if reading:
                raise Problem(_UNCONFIRMED)
            continue
        prefix = line[:len(line) - len(line.lstrip())]
        if not prefix:
            raise Problem(_UNCONFIRMED)
        if indent is None:
            indent = prefix
        if reading:
            if prefix == indent and line.strip() == "}":
                reading = False
            elif line.startswith(indent * 2):
                args.append(line[len(indent) * 2:])
            else:
                raise Problem(_UNCONFIRMED)
            continue
        # Ignore nested environment and resource-coalition fields, which
        # can repeat state, path or pid under their own indentation.
        if prefix != indent:
            continue
        match = re.fullmatch(r"(path|state|pid|arguments|type|program|last exit code) = (.*)", line.lstrip())
        if match:
            name, value = match.groups()
            if name in fields:
                raise Problem(_UNCONFIRMED)
            fields[name] = value
            reading = name == "arguments" and value == "{"
    if (reading or not args or not fields.get("state") or not fields.get("path", "").startswith("/")
            or fields.get("type") != "LaunchAgent" or fields.get("program") != args[0]):
        raise Problem(_UNCONFIRMED)
    pid = fields.get("pid", "")
    if "pid" in fields and not re.fullmatch(r"[1-9][0-9]{0,9}", pid):
        raise Problem(_UNCONFIRMED)
    state = "running" if fields["state"] == "running" and pid else "loaded"
    result = dict(path=fields["path"], args=args, state=state, pid=int(pid) if pid else None)
    code = fields.get("last exit code", "")
    if re.fullmatch(r"0|[1-9][0-9]{0,2}", code) and int(code) <= 255:
        result["lastExitCode"] = int(code)
    return result


def inspect(label):
    if not isinstance(label, str) or not _LABEL.fullmatch(label):
        raise Problem("Invalid login job label.")
    target = domain() + "/" + label
    response = _run("print", target)
    if response.returncode:
        # A missing desktop session, permissions failure or timeout must never
        # be interpreted as proof that the service does not exist.
        absent = f'Could not find service "{label}" in domain for user gui: {os.getuid()}'.encode()
        if (response.returncode in (3, 113) and not response.stdout
                and response.stderr.splitlines() in ([absent], [b"Bad request.", absent])):
            return None
        raise Problem(_UNCONFIRMED)
    return _parse(response.stdout, target)


def _validate_path(path):
    if (not isinstance(path, Path) or path.anchor != "/" or ".." in path.parts
            or len(path.parts) < 5 or path.parent != Path.home() / "Library" / "LaunchAgents"
            or path.suffix != ".plist" or not _LABEL.fullmatch(path.stem)):
        raise Problem("Invalid login job location.")


def bootstrap(path):
    _validate_path(path)
    if _run("bootstrap", domain(), str(path)).returncode:
        raise Problem(_UNCONFIRMED)


def bootout(path):
    # Stop the exact service whose arguments and source path were verified.
    # A missing or replaced plist must never choose the service to unload.
    _validate_path(path)
    if _run("bootout", domain() + "/" + path.stem).returncode:
        raise Problem(_UNCONFIRMED)

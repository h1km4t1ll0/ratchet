"""Witness a worker's exit independently of the paired bridge process."""

import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile

import chat_journal
from chat_scope import inputs


_HOST = str(Path(__file__).resolve().with_name("chat_host.py"))
_COMMAND = [sys.executable, "-I", "-B", _HOST]


def launch(spawn, parent, tenant, chat, token, original, previous, payload):
    env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "TMPDIR", "LANG", "CODEX_HOME") if k in os.environ}
    with chat_journal.lease(parent) as fd, tempfile.TemporaryFile(dir=parent) as source:
        run = Path(tempfile.mkdtemp(dir=parent, prefix="draft-"))
        ticket = chat_journal.Ticket.claim(run, tenant, chat, token, original, previous)
        env["RATCHET_TICKET"] = hashlib.sha256(ticket.raw).hexdigest()
        env["RATCHET_LEASE"] = str(fd)
        source.write(json.dumps(payload, ensure_ascii=False).encode())
        source.seek(0)
        child = spawn(_COMMAND, stdin=source, cwd=run, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                      env=env, pass_fds=(fd,), start_new_session=True)
        return run, ticket, child


def supervise(Host, Job, root, run, stream):
    """TERM belongs to the bridge. Only it can confirm an interrupted verification."""
    stopped = False

    def stop(*_):
        nonlocal stopped
        stopped = True

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    fd = int(os.environ.pop("RATCHET_LEASE"))
    ticket = chat_journal.Ticket.pending(run, os.environ.pop("RATCHET_TICKET"))
    data, original = inputs(root, run, stream)
    if ticket.record["original"] != (original.draft if original else run.name):
        raise ValueError("Different original approval.")
    owner = Host(root, data["tenant"], data["files"])
    stream.seek(0)
    if stopped:
        return 2
    with subprocess.Popen([*_COMMAND, "--worker"], stdin=stream, pass_fds=(fd,)) as child:
        while not stopped:
            try:
                child.wait(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                continue
        if stopped:
            if child.poll() is not None:
                return 2
            child.terminate()
            return 130 if child.wait() == 130 else 2
        code = child.returncode
        if code not in (0, 1):
            return 2
        owner.job = Job(root, data["tenant"], ticket.record["chat"], ticket.record["run"],
                        data["base"], data["files"], data["goal"], original,
                        focused=data.get("focused", False), observed=(ticket, child))
        state = owner._status()
        if code == 0 and state["stage"] != "ready":
            return 2
        return code

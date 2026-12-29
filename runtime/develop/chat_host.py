"""One private, approved development run at a time for a paired Codex tenant."""

import asyncio
import json
import os
from pathlib import Path
import secrets
import signal
from subprocess import DEVNULL, Popen
import sys
import tempfile
import time
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
if __name__ == "__main__":
    sys.path.insert(0, str(HERE))

from artifacts import DRAFT, directory, read_private
import chat_journal
import chat_retry
from chat_scope import _ID, _KEY, _REVISION, _files, _folder, _goal, _matches, verification_details
from checkout import _CREDENTIAL, _FILE_BYTES, _changes, _git, _head, _text
from progress import public_task
from session import mission_receipt


_CHECKS = ("prepare", "setup", "interface", "proof", "tests")
_DIFF_LIMIT = 128 * 1024
_PR_LIMIT = 32 * 1024


def _unique(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError("Duplicate field.")
    return result


def _line(reply):
    wire = json.dumps(reply, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
    if len(wire) <= 1024 * 1024:
        return wire
    error = dict(pair=reply["pair"], seq=reply["seq"], error="Development response exceeds the size limit.")
    return json.dumps(error).encode() + b"\n"


def _base(root, files):
    from develop import focus_bytes

    base = _head(root)
    if not _matches(_REVISION, base):
        raise ValueError("Expected a SHA-1 Git checkout.")
    records = _git(root, "ls-tree", "-rlz", base, "--", *files)
    found = {}
    for row in records.split(b"\0")[:-1]:
        fields, name = row.split(b"\t", 1)
        mode, _, _, size = fields.split()
        if mode not in (b"100644", b"100755") or int(size) > _FILE_BYTES:
            raise ValueError("Only ordinary bounded sources are allowed.")
        path = name.decode()
        found[path] = focus_bytes(path, int(size))
    if found.keys() != set(files):
        raise ValueError("Expected committed Rattle sources.")
    return base, {path: size for path, size in found.items() if size}


def worker(root, run, stream):
    """Fixed child entry point. The approval is data on stdin, never a command."""
    import develop

    raw = stream.read(32769)
    if len(raw) > 32768:
        raise ValueError("Oversized development input.")
    data = json.loads(raw, object_pairs_hook=_unique)
    fields = {"tenant", "files", "goal", "base"}
    options = {}
    if isinstance(data, dict) and data.get("focused") is True:
        fields.add("focused")
        options["focused"] = True
    if (not isinstance(data, dict) or set(data) not in (fields, fields | {"recheckOf", "checkpoint"})
            or not _matches(_REVISION, data["base"]) or not _goal(data["goal"]) or not _files(data["files"])
            or (options and len(data["files"]) != 1)
            or not DRAFT.fullmatch(run.name) or run.parent != _folder(root, data["tenant"])):
        raise ValueError("Invalid development input.")
    if "recheckOf" in data:
        saved = chat_retry.approved(root, run.parent, data["recheckOf"], data)
        if run.name == saved.draft or data["checkpoint"] != chat_retry.fingerprint(saved):
            raise ValueError("The reviewed checkpoint changed.")
        return develop.recheck(root, run, saved.draft, watch=True, approved=saved)
    develop.propose(root, run, data["files"], data["goal"], "full",
                    mission=True, watch=True, approved_base=data["base"], **options)


def _checked_draft(folder, run, snapshot, diff, checked, original=None):
    """Only share the host's exact PR and committed patch for this approved mission."""
    import develop
    import recovery

    base, tip = snapshot["base"], snapshot["revision"]
    branch, files = snapshot["branch"], snapshot["files"]
    checkout = run / "checkout"
    with directory(Path("checkout/.git"), folder):
        if (_head(checkout) != tip or _git(checkout, "symbolic-ref", "HEAD") != f"refs/heads/{branch}\n".encode()):
            raise ValueError("Different draft branch or commit.")
        headers, _, message = _git(checkout, "cat-file", "commit", tip).partition(b"\n\n")
        parents = [line for line in headers.splitlines() if line.startswith(b"parent ")]
        if parents != [b"parent " + base.encode()]:
            raise ValueError("Different base revision.")
        sources = {path: _text(_git(checkout, "cat-file", "blob", f"{base}:{path}").decode()) for path in files}
        focused = snapshot.get("focused") is True
        prompt = develop.request(snapshot["goal"], sources, True, focused=focused)
        calls = checked.get("callsUsed")
        raw = read_private(folder, "mission.json", 2 * 1024 * 1024)
        receipt = mission_receipt(raw, prompt, calls, focused=focused)
        metadata = recovery.metadata(run.name, base, files, snapshot["goal"], receipt["task"]["runId"], focused)
        response = read_private(folder, "response.json", 512 * 1024)
        proposal = develop.parse(receipt["reports"][-1])
        if original is not None:
            chat_retry.release(folder, run, original, receipt["task"], proposal)
            if (raw, response, diff) != (original.mission, original.response, original.diff):
                raise ValueError("Different rechecked receipt.")
        elif read_private(folder, "recheck.json", 65536) != recovery._record(metadata, raw, response, diff):
            raise ValueError("Different mission checkpoint.")
        counters = public_task(receipt["task"])
        counters.pop("outline", None)
        if (checked != counters or message != (proposal["title"] + "\n").encode()
                or any(snapshot.get(key) != proposal[key] for key in ("title", "summary"))):
            raise ValueError("Different reviewed proposal.")
        develop._match_locations(sources, proposal["edits"], receipt["sourceCheck"]["edits"])
        changed = _changes(sources, proposal["edits"])
        flags = ("--no-ext-diff", "--no-textconv", "--no-color", "--no-renames")
        paths = _git(checkout, "diff", *flags, "--name-only", "-z", base, tip, "--")
        if set(paths.decode().split("\0")[:-1]) != set(changed) or any(
                _git(checkout, "cat-file", "blob", f"{tip}:{path}") != text.encode()
                for path, text in changed.items()):
            raise ValueError("Different committed sources.")
        if diff != _git(checkout, "diff", *flags, base, tip, "--", *files):
            raise ValueError("Different committed diff.")

    # Reuse the full-verdict template, including evidence and source locations.
    # Never substitute a partial document or share unrelated text from the run.
    candidate = SimpleNamespace(branch=branch, base=base, files=files)
    expected = develop._draft(candidate, tip, proposal, calls, "full", receipt,
                              original.draft if original else None).encode()
    draft = read_private(folder, "PR.md", len(expected))
    if draft != expected:
        raise ValueError("Different local review draft.")
    if len(draft) <= _PR_LIMIT and not _CREDENTIAL.search(draft.decode()):
        return draft.decode()


class Job:
    def __init__(self, root, tenant, chat, token, base, files, goal, original=None, *,
                 previous=None, resume=None, focused=False):
        self.chat = chat
        self.request = dict(run=token, base=base, files=files.copy(), goal=goal)
        if original is not None:
            focused = original.focused
        if focused:
            self.request["focused"] = True
        self.stopping = False
        self.disconnected = resume is not None and resume.record["exit"] == 130
        self.result = None
        self.original = self.checkpoint = original
        self.consumed = False
        if resume is not None:
            self.ticket, self.child = resume, None
            self.run = resume.parent / resume.record["draft"]
            self.request.update(restored=True, restoredFrom=resume.record["run"])
            if self.run.name != original.draft:
                self.request["recheck"] = True
            else:
                self.original = None
            return
        self.run = Path(tempfile.mkdtemp(dir=_folder(root, tenant), prefix="draft-"))
        self.ticket = chat_journal.Ticket.claim(self.run, tenant, chat, token, original, previous)
        payload = dict(tenant=tenant, goal=goal, files=files, base=base)
        if focused:
            payload["focused"] = True
        if original is not None:
            self.request["recheck"] = True
            payload.update(recheckOf=original.draft, checkpoint=chat_retry.fingerprint(original))
        env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "TMPDIR", "LANG", "CODEX_HOME") if k in os.environ}
        with tempfile.TemporaryFile(dir=self.run.parent) as source:
            source.write(json.dumps(payload, ensure_ascii=False).encode())
            source.seek(0)
            self.child = Popen([sys.executable, "-I", "-B", str(Path(__file__).resolve())],
                               stdin=source, cwd=self.run, stdout=DEVNULL, stderr=DEVNULL,
                               env=env, start_new_session=True)

    def poll(self):
        return self.child.poll() if self.child is not None else self.ticket.record["exit"]

    def stop(self):
        if not self.stopping and self.poll() is None:
            self.child.terminate()
            self.stopping = True

    def disconnect(self):
        # A user cancellation is final. A bridge shutdown can only hand off
        # work after the worker caught TERM and completed its own cleanup.
        if self.child is None:
            return False
        if self.stopping or self.poll() is not None:
            self.child.wait()
            return not self.stopping
        self.child.terminate()
        self.disconnected = self.child.wait() == 130 and self.poll() == 130
        self.stopping = not self.disconnected
        return self.disconnected

    def _progress(self, folder, exit_code):
        snapshot = json.loads(read_private(folder, "progress.json", 2 * 1024 * 1024), object_pairs_hook=_unique)
        branch = "hex/" + self.run.name
        if (not isinstance(snapshot, dict) or snapshot.get("branch") != branch or snapshot.get("mode") != "full"
                or snapshot.get("focused") is not self.request.get("focused")
                or (snapshot.get("recheckOf") != self.original.draft if self.original else "recheckOf" in snapshot)
                or any(snapshot.get(key) != self.request[key] for key in ("base", "files", "goal"))):
            raise ValueError("Different draft.")
        details = {}
        elapsed = snapshot.get("elapsedSeconds")
        if type(elapsed) is int and 0 <= elapsed <= 0xFFFF_FFFF:
            details["elapsedSeconds"] = elapsed
        # Full snapshots omit phases for compatibility. Focused snapshots retain the single phase.
        phases = 1 if self.request.get("focused") else 4
        task = snapshot.get("task")
        if isinstance(task, dict):
            if type(task.get("phases", 4)) is not int or task.get("phases", 4) != phases:
                raise ValueError("Different mission profile.")
            details["task"] = public_task(dict(task, phases=phases))
            details["task"].pop("outline", None)
        stage = snapshot.get("stage")
        check = snapshot.get("checkStage")
        if check in _CHECKS:
            details["checkStage"] = check
        if exit_code is None:
            updated = snapshot.get("updated")
            if type(updated) is int and 0 < updated <= time.time_ns() // 1_000_000 - 30_000:
                details["workerDelayed"] = True
            if stage == "ready":
                stage = "verifying"
            if self.stopping or stage == "stopped":
                stage = "stopping"
            if stage not in ("starting", "mission", "applying", "verifying", "stopping"):
                raise ValueError("Unknown draft stage.")
            if stage == "verifying":
                details.update(verification_details(snapshot, details, phases))
            return dict(details, stage=stage)

        # The trusted worker emits ready only after full verification and commit.
        # A stop, stale file, failed exit or unconfirmed receipt can never release a diff.
        revision = snapshot.get("revision")
        checked = details.get("task", {})
        if (self.stopping or exit_code != 0 or stage != "ready" or not _matches(_REVISION, revision)
                or revision == self.request["base"] or checked.get("completed") != phases
                or checked.get("reviewState") != "approved"):
            if exit_code and stage == "stopped" and not self.stopping:
                details.update(chat_retry.failure(folder, self.run, checked, check))
                if exit_code == 1 and details["reason"] == "proof" and snapshot.get("proofMemory") is True:
                    details["proofMemory"] = True
            return dict(details, stage="stopped")
        diff = read_private(folder, "change.diff", 2 * 1024 * 1024)
        if not diff or snapshot.get("diff") != diff.decode():
            raise ValueError("Different diff.")
        draft = _checked_draft(folder, self.run, snapshot, diff, checked, self.original)
        details.pop("checkStage", None)
        if draft is not None:
            details["pr"] = draft
        if len(diff) <= _DIFF_LIMIT:
            details["diff"] = snapshot["diff"]
        return dict(details, stage="ready", revision=revision, branch=branch)

    def status(self):
        if self.result is not None:
            return self.result
        exit_code = self.poll()
        try:
            with directory(self.run) as folder:
                progress = self._progress(folder, exit_code)
        except (ValueError, OSError, RuntimeError):
            stage = "stopping" if self.stopping else "starting"
            progress = dict(stage="stopped" if exit_code is not None else stage)
        if progress["stage"] == "stopped":
            progress.setdefault("reason", "cancelled" if self.stopping else "interrupted")
        status = {**self.request, **progress}
        if self.child is not None and exit_code is not None:
            self.result = status
        return status


class Refused(Exception):
    """Only these fixed messages may cross the bridge."""


class Host:
    def __init__(self, root, tenant, files, *, low_memory=False):
        if not _matches(_ID, tenant) or not _files(files):
            raise ValueError("Choose one to eight distinct public src/*.rt files.")
        self.root = root.resolve(strict=True)
        self.tenant = tenant
        self.files = tuple(files)
        self.low_memory = low_memory
        _base(self.root, self.files)
        self.pair = self.job = None
        self.pending = {}
        self.seen = set()

    def bind(self, pair):
        if self.pair is not None or not _matches(_KEY, pair):
            raise ValueError("Expected a fresh Codex pairing.")
        self.pair = pair

    def _info(self, chat):
        base, limits = _base(self.root, self.files)
        current = None
        if self.job is not None and self.job.child is not None:
            if self.job.chat == chat:
                current = self._status()
        else:
            try:
                if self.job is None and (self.root / "build/chat-develop" / self.tenant).exists():
                    ticket, saved = chat_journal.latest(_folder(self.root, self.tenant), self.tenant, chat)
                    if (_files(saved.files) and _goal(saved.goal) and saved.base == base
                            and set(saved.files).issubset(self.files)):
                        self.job = Job(self.root, self.tenant, chat, secrets.token_hex(16),
                                       base, saved.files, saved.goal, original=saved, resume=ticket)
                if self.job and self.job.chat == chat:
                    current = self._status()
            except (ValueError, RuntimeError, OSError):
                self.job = None
        busy = (current["stage"] not in ("ready", "stopped") if current
                else self.job is not None and self.job.poll() is None)
        now = time.monotonic()
        self.pending = {key: item for key, item in self.pending.items() if item[2] > now}
        token = secrets.token_hex(16)
        self.pending[chat] = token, base, now + 120, limits
        info = dict(base=base, files=list(self.files), busy=busy, token=token, current=current)
        if limits:
            info["focusBytes"] = limits.copy()
        if self.low_memory:
            info["lowMemory"] = True
        return info

    def _status(self):
        job = self.job
        state = self._inspect(job)
        if job.child is None:
            if _head(self.root) != state["base"] or not set(state["files"]).issubset(self.files):
                raise ValueError("The mission scope changed.")
            job.ticket.validate(state, job.checkpoint)
        elif state["stage"] == "ready" or state.get("canRecheck"):
            job.ticket.confirm(state, job.checkpoint, job.poll())
        return state

    def _inspect(self, job):
        state = job.status()
        if (state["stage"] != "stopped" or state["reason"] not in chat_retry.STAGES
                or job.stopping or job.consumed or job.poll() != (130 if job.disconnected else 1)
                or not set(job.request["files"]).issubset(self.files)):
            return state
        try:
            parent = _folder(self.root, self.tenant)
            origin = job.original.draft if job.original else job.run.name
            saved = chat_retry.approved(self.root, parent, origin, job.request,
                                        current=job.run, reason=state["reason"])
            if job.checkpoint is not None and job.checkpoint != saved:
                return state
            job.checkpoint = saved
            if job.disconnected:
                state = dict(state, reason="interrupted", verificationInterrupted=True)
                state.pop("log", None)
            return dict(state, canRecheck=True)
        except (ValueError, RuntimeError, OSError):
            return state

    def _recheck(self, chat, request, expires):
        job = self.job
        if (not job or set(request) != {"op", "id", "run", "confirmed"} or request["confirmed"] is not True
                or chat != job.chat or request["run"] != job.request["run"]
                or not self._status().get("canRecheck") or self.job is not job or job.consumed
                or time.time_ns() // 1_000_000 >= expires):
            raise Refused("Verification retry unavailable.")
        # Consume before spawning. A lost response must never submit the same check twice.
        job.consumed = True
        self.pending.pop(chat, None)
        saved = job.checkpoint
        self.job = Job(self.root, self.tenant, chat, secrets.token_hex(16),
                       saved.base, saved.files, saved.goal, original=saved, previous=job.ticket)
        return self._status()

    def _start(self, chat, request, expires):
        approval = self.pending.get(chat)
        focused = request.get("focused") is True
        fields = {"op", "id", "base", "token", "files", "input", "confirmed"}
        if focused:
            fields.add("focused")
        if request.get("provider") == "codex":
            fields.add("provider")
        if (set(request) != fields
                or request["confirmed"] is not True or not approval or request["token"] != approval[0]
                or request["base"] != approval[1] or time.monotonic() >= approval[2]):
            raise Refused("Review and confirm the current development request.")
        del self.pending[chat]
        files = request["files"]
        if not _files(files) or not set(files).issubset(self.files) or not _goal(request["input"]):
            raise Refused("Choose approved files and enter a goal up to 4096 bytes.")
        if focused and (len(files) != 1 or len(request["input"].encode()) > approval[3].get(files[0], 0)):
            raise Refused("Choose one file and a goal that fit the focused mission.")
        if self.job and self.job.poll() is None:
            raise Refused("A development mission is already running.")
        if (_head(self.root) != approval[1] or time.monotonic() >= approval[2]
                or time.time_ns() // 1_000_000 >= expires):
            raise Refused("Review the current source revision and confirm again.")
        self.job = Job(self.root, self.tenant, chat, approval[0], approval[1], files, request["input"], focused=focused)
        return self._status()

    def _request(self, request, expires):
        if not isinstance(request, dict) or not _matches(_ID, request.get("id")):
            raise Refused("Invalid development request.")
        chat, op = request["id"], request.get("op")
        if op == "developInfo" and set(request) == {"op", "id"}:
            return self._info(chat)
        if op == "developStart":
            return self._start(chat, request, expires)
        if op == "developRecheck":
            return self._recheck(chat, request, expires)
        if (op in ("developStatus", "developStop") and set(request) == {"op", "id", "run"}
                and self.job and self.job.chat == chat and self.job.request["run"] == request["run"]):
            if op == "developStop":
                self.job.stop()
            return self._status()
        raise Refused("Development mission unavailable.")

    def handle(self, frame):
        if (not self.pair or not isinstance(frame, dict)
                or frame.get("pair") != self.pair or frame.get("tenant") != self.tenant):
            raise ValueError("Unexpected development pairing.")
        if frame.get("ping") is True and set(frame) == {"ping", "pair", "tenant"}:
            return dict(pair=self.pair, ok=True)
        seq = frame.get("seq")
        if not _matches(_KEY, seq):
            raise ValueError("Invalid request identifier.")
        route = dict(pair=self.pair, seq=seq)
        try:
            if seq in self.seen:
                raise Refused("Development request already consumed.")
            self.seen.add(seq)
            expires = frame.get("expires")
            if (set(frame) != {"pair", "tenant", "seq", "expires", "request"}
                    or type(expires) is not int or expires <= time.time_ns() // 1_000_000):
                raise Refused("Development request expired.")
            return dict(route, data=self._request(frame["request"], expires))
        except Refused as error:
            return dict(route, error=str(error))
        except (ValueError, OSError, RuntimeError):
            return dict(route, error="Could not confirm the development request.")

    def close(self):
        if self.job and self.job.disconnect():
            try:
                self._status()
            except (ValueError, RuntimeError, OSError):
                pass  # Never overwrite a newer host's claim or offer unconfirmed evidence.

    async def serve(self, peer):
        while True:
            raw = await asyncio.wait_for(peer.stdout.readline(), 15)
            if not raw:
                raise EOFError("Development bridge closed.")
            frame = json.loads(raw, object_pairs_hook=_unique)
            # Git checks run off the model event loop. Finish any in-flight launch
            # before close() decides whether there is a worker to stop.
            pending = asyncio.get_running_loop().run_in_executor(None, self.handle, frame)
            try:
                reply = await asyncio.shield(pending)
            except asyncio.CancelledError:
                # Another signal can cancel the bridge while the executor
                # is still launching the job or recording an explicit Stop.
                while not pending.done():
                    try:
                        await asyncio.shield(pending)
                    except asyncio.CancelledError:
                        continue
                pending.result()
                raise
            peer.stdin.write(_line(reply))
            await peer.stdin.drain()


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        worker(HERE.parents[1], Path.cwd(), sys.stdin.buffer)
    except KeyboardInterrupt:
        sys.exit(130)
    except (ValueError, OSError, RuntimeError):
        sys.exit(1)

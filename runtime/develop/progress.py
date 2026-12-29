"""Publish an opt-in, read-only view of one disposable development mission."""

from contextlib import contextmanager
import json
import os
import re
import sys
import tempfile
from threading import Event, Lock, Thread
import time

if __package__:
    from .session import valid_worker_calls
else:
    from session import valid_worker_calls


def _now():
    return time.time_ns() // 1_000_000


_ID = re.compile(r"[a-f0-9]{32}")
_READ_ERRORS = (OSError, RuntimeError, ValueError)
_REPORT_BYTES = 16 * 1024
PROOF_STEPS = ("gate", "theorem", "verdict")


def _text(value, limit):
    if not isinstance(value, str) or not 0 < len(value) <= limit or not value.strip() or "\0" in value:
        return False
    try:
        return len(value.encode("utf-8")) <= limit
    except UnicodeError:
        return False


def _mission(task, prompt):
    run, completed = task.get("runId"), task.get("completed")
    return (task.get("id") == "mission" and isinstance(run, str) and _ID.fullmatch(run)
            and _text(prompt, 8192) and task.get("prompt") == prompt
            and type(task.get("phases")) is int and task["phases"] == 4
            and type(task.get("parallelism")) is int and task["parallelism"] == 2
            and type(task.get("callLimit")) is int and task["callLimit"] == 16
            and type(completed) is int and 0 <= completed <= 4
            and task.get("status") in ("running", "stopping", "stopped", "interrupted", "failed", "completed")
            and (task["status"] == "completed") == (completed == 4))


def _reports(rows, task, count):
    """Mirror the ordered mission transcript. Stop at the sampled checkpoint.

    The messages read can run ahead of taskStatus. A saved research reply
    needs its own phase header and attempt, even if a later phase is visible.
    """
    if not isinstance(rows, list) or not 1 <= count <= 3 or not 2 * count <= len(rows) <= 256:
        return None
    reports = []
    active = False
    common = {"time", "role", "content"}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("content"), str):
            return None
        role = row.get("role")
        if not active:
            if (role != "user" or row.keys() - common - {"taskRun", "phase", "phases"}
                    or row.get("taskRun") != task["runId"]
                    or type(row.get("phase")) is not int or row["phase"] != len(reports) + 1
                    or type(row.get("phases")) is not int or row["phases"] != 4
                    or (not reports and row["content"] != task["prompt"])):
                return None
            active = True
        elif role == "assistant":
            attempt = row.get("attempt")
            if (row.keys() - common - {"base", "taskReport", "attempt"}
                    or row.get("taskReport") != task["runId"]
                    or type(row.get("base")) is not int or row["base"] != len(reports)
                    or not isinstance(attempt, str) or not _ID.fullmatch(attempt)
                    or any(key == attempt for key, _ in reports)):
                return None
            reports.append((attempt, row["content"]))
            if len(reports) == count:
                return reports
            active = False
        elif role not in ("action", "observation", "count_receipt") or row.keys() - common:
            return None
    return None


def _report_inputs(rows):
    """Four ordered lists of earlier report numbers, never report content."""
    if not isinstance(rows, list) or len(rows) != 4:
        return False
    for phase, row in enumerate(rows):
        if not isinstance(row, list) or len(row) > phase or (phase and not row):
            return False
        if any(type(n) is not int or not 1 <= n <= phase for n in row) or row != sorted(set(row)):
            return False
    return len(rows[-1]) == 3


def public_task(task):
    """Do not publish prompts, drafts, credentials, raw errors or approval identifiers."""
    result = {}
    focused = type(task.get("phases")) is int and task["phases"] == 1
    if focused:
        result["phases"] = 1
    for key in ("completed", "partner", "staged", "callsUsed", "callLimit", "meteredCalls",
                "reportedTokens", "repairs"):
        if type(task.get(key)) is int:
            result[key] = task[key]
    if task.get("reviewState") in ("requested", "checking", "repairing", "approved", "rejected"):
        result["reviewState"] = task["reviewState"]
    outline = task.get("outline")
    if not focused and isinstance(outline, list) and len(outline) == 4 and all(_text(s, 160) for s in outline):
        result["outline"] = outline
    if valid_worker_calls(task):
        result["workerCalls"] = task["workerCalls"].copy()
        fields = ("callsUsed", "meteredCalls", "reportedTokens")
        for key in ("phaseUsage", "workerUsage"):
            if key in task:
                result[key] = [{field: row[field] for field in fields} for row in task[key]]
        if focused and task.get("dependencies") == [[]]:
            result["dependencies"] = [[]]
        elif not focused and _report_inputs(task.get("dependencies")):
            result["dependencies"] = [row.copy() for row in task["dependencies"]]
    return result


class Progress:
    def __init__(self, run, goal, files, base, mode, *, watch_chat=False, recheck_of=None, focused=False):
        self.run = run
        self.started_ns = time.monotonic_ns()
        self.data = dict(started=_now(), goal=goal, files=list(files), base=base, mode=mode,
                         branch="hex/" + run.name, stage="starting")
        if focused:
            self.data["focused"] = True
        if recheck_of is not None:
            self.data["recheckOf"] = recheck_of
        self.watch_chat = watch_chat
        self.identity = None
        self.completed = 0
        self.updated = 0
        self.reports = []
        if watch_chat:
            self.data["chat"] = []
        self.lock = Lock()
        self.done = Event()
        self.pulse = Thread(target=self._heartbeat, daemon=True)
        self.warned = False

    def __enter__(self):
        self.update("starting")
        self.pulse.start()
        return self

    def __exit__(self, kind, *_):
        self.done.set()
        self.pulse.join()
        if kind or self.data["stage"] != "ready":
            self.update("stopped")

    def _heartbeat(self):
        while not self.done.wait(6):
            self.update()

    def checking(self, stage):
        # Never pass commands, compiler output or exceptions to the viewer.
        if stage in ("setup", "interface", "proof", "tests"):
            self.update(checkStage=stage)
        elif stage in PROOF_STEPS:
            self.update(proofStep=stage)

    def update(self, stage=None, *, task=None, reports=None, **fields):
        with self.lock:
            if stage:
                self.data["stage"] = stage
            if isinstance(task, dict):
                self.data["task"] = public_task(task)
                if self.watch_chat:
                    if self.identity != task.get("runId"):
                        self.data["chat"] = []
                    if reports is not None:
                        self.data["chat"] = []
                        for text in reports[:3]:
                            if not _text(text, _REPORT_BYTES) or task["prompt"] in text:
                                break
                            self.data["chat"].append(text)
            fields.pop("chat", None)
            # Freeze the worker's own duration in the same snapshot as its heartbeat.
            elapsed = (time.monotonic_ns() - self.started_ns) // 1_000_000_000
            self.data.update(fields, updated=_now(), elapsedSeconds=elapsed)
            if self.data.get("stage") != "verifying" or self.data.get("checkStage") != "proof":
                self.data.pop("proofStep", None)
            try:
                # The viewer can never read half a checkpoint. Do not retry
                # or cancel a provider request when the display is unavailable.
                with tempfile.NamedTemporaryFile(dir=self.run, delete=False) as out:
                    out.write(json.dumps(self.data, ensure_ascii=False).encode())
                os.replace(out.name, self.run / "progress.json")
            except (OSError, ValueError):
                if not self.warned:
                    print("Could not save the local viewer snapshot.", file=sys.stderr)
                    self.warned = True

    def approved(self, receipt):
        # HexSession has already checked the complete receipt and matched it
        # to this prompt. It supersedes any missed or stale live snapshot.
        task = receipt["task"]
        chat = None
        if self.watch_chat:
            reports = receipt.get("reports")
            chat = []
            if (_mission(task, task.get("prompt")) and task["completed"] == 4
                    and task.get("reviewState") == "approved"
                    and isinstance(reports, list) and len(reports) == 4):
                chat = reports[:3]
        self.update("applying", task=task, reports=chat, reviewNote=task["reviewNote"], checkStage="prepare")

    def _sample(self, session, prompt, stop):
        # Both reads share the original four-second poll budget. A failed
        # messages read waits for new evidence or the terminal result.
        deadline = time.monotonic() + 4
        try:
            task = session._api("taskStatus", timeout=4)
        except _READ_ERRORS:
            return
        if not isinstance(task, dict) or task.get("id") != "mission" or stop.is_set():
            return
        if not self.watch_chat:
            self.update(task=task)
            return
        self._chat(session, prompt, task, deadline, stop)

    def _chat(self, session, prompt, task, deadline, stop=None):
        terminal = stop is None
        if (not _mission(task, prompt) or self.identity not in (None, task["runId"])
                or type(task.get("updated")) is not int or not self.updated <= task["updated"] < 2**64
                or task["completed"] < self.completed):
            return
        if terminal and task["status"] not in ("stopped", "failed", "interrupted"):
            return
        # At teardown a confirmed checkpoint can outpace the last poll,
        # or a live messages read may have failed at this very count.
        previous = len(self.reports) if terminal else self.completed
        self.identity = task["runId"]
        self.completed, self.updated = task["completed"], task["updated"]
        remaining = deadline - time.monotonic()
        if previous < self.completed <= 3 and remaining > 0 and (terminal or not stop.is_set()):
            try:
                rows = session._api("messages", id="mission", timeout=remaining)
                result = _reports(rows, task, self.completed)
                if (result and result[:len(self.reports)] == self.reports
                        and all(_text(text, _REPORT_BYTES) and prompt not in text for _, text in result)):
                    self.reports = result
            except _READ_ERRORS:
                pass
        if terminal or not stop.is_set():
            self.update("stopped" if terminal else None, task=task, reports=[text for _, text in self.reports])

    @contextmanager
    def observe(self, session, prompt=None):
        stop = Event()

        def sample():
            while not stop.wait(2):
                self._sample(session, prompt, stop)

        def stopped(task):
            # Only one reader owns the validated prefix. Give an in-flight
            # poll and the final messages read one shared timeout.
            deadline = time.monotonic() + 4
            stop.set()
            thread.join(timeout=4)
            if not thread.is_alive():
                self._chat(session, prompt, task, deadline)

        self.update("mission")
        thread = Thread(target=sample, daemon=True)
        thread.start()
        try:
            if self.watch_chat:
                session.on_mission_stop = stopped
            yield
        finally:
            if self.watch_chat:
                session.on_mission_stop = None
            stop.set()
            thread.join()

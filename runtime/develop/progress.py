"""Publish an opt-in, read-only view of one disposable development mission."""

from contextlib import contextmanager
import json
import os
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
    for key in ("completed", "partner", "staged", "callsUsed", "callLimit", "meteredCalls",
                "reportedTokens", "repairs"):
        if type(task.get(key)) is int:
            result[key] = task[key]
    if isinstance(task.get("reviewState"), str):
        result["reviewState"] = task["reviewState"]
    outline = task.get("outline")
    if isinstance(outline, list) and len(outline) == 4 and all(isinstance(s, str) for s in outline):
        result["outline"] = outline
    if valid_worker_calls(task):
        result["workerCalls"] = task["workerCalls"].copy()
        if _report_inputs(task.get("dependencies")):
            result["dependencies"] = [row.copy() for row in task["dependencies"]]
    return result


class Progress:
    def __init__(self, run, goal, files, base, mode):
        self.run = run
        self.data = dict(started=_now(), goal=goal, files=list(files), base=base, mode=mode,
                         branch="hex/" + run.name, stage="starting")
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

    def update(self, stage=None, *, task=None, **fields):
        with self.lock:
            if stage:
                self.data["stage"] = stage
            if isinstance(task, dict):
                self.data["task"] = public_task(task)
            self.data.update(fields, updated=_now())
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

    @contextmanager
    def observe(self, session):
        stop = Event()

        def sample():
            while not stop.wait(2):
                try:
                    task = session._api("taskStatus", timeout=4)
                except (RuntimeError, OSError):
                    continue
                if isinstance(task, dict) and task.get("id") == "mission" and not stop.is_set():
                    self.update(task=task)

        self.update("mission")
        thread = Thread(target=sample, daemon=True)
        thread.start()
        try:
            yield
        finally:
            stop.set()
            thread.join()

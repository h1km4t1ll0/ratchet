"""Preserve bounded evidence from an expired disposable reference run."""

import json
from pathlib import Path
import sys

from evidence import reference_trace, supported
from recorder import snapshot


def partial(case, changed, data):
    task = "bench2" if case in ("booking", "shares") and changed else "bench1"
    log = data / "logs" / "tools.jsonl"
    trace = None
    try:
        # The task may have stopped halfway through a log entry.
        if not log.is_symlink() and log.is_file() and log.stat().st_size <= 4194304:
            trace = reference_trace(case, log, task)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return {
        "case": case,
        "changed": changed,
        "trace": trace,
        "trace_ok": supported(case, trace),
        "snapshot": snapshot(case, data / "task_drives" / task, changed),
    }


def data_directory():
    return Path.home() / "Ouroboros" / "data"


if __name__ == "__main__":
    data = data_directory()
    print("PARTIAL", json.dumps(partial(sys.argv[1], sys.argv[2:] == ["--changed"], data)))

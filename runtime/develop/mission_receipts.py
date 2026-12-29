"""Validate development receipts against the exact profile the host requested."""

import json
import re


# Fixed receipt order, independent of the model's phase titles.
MISSION_WORKERS = (
    ("Planner", 4),
    ("Source researcher", 4),
    ("Boundary researcher", 4),
    ("Implementer", 2),
    ("Reviewer", 2),
)


def _unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate mission receipt field.")
    return fields


def _text(value, limit):
    return isinstance(value, str) and bool(value.strip()) and len(value.encode()) <= limit


def _source_check(check):
    """Validate the receipt shape before matching the ranges against the committed tree."""
    if (not isinstance(check, dict) or set(check) != {"repaired", "edits"}
            or type(check["repaired"]) is not bool
            or not isinstance(check["edits"], list) or not 1 <= len(check["edits"]) <= 32):
        return False
    ranges = {}
    for edit in check["edits"]:
        if not isinstance(edit, dict) or set(edit) != {"path", "start", "end", "line"}:
            return False
        path, start, end, line = edit["path"], edit["start"], edit["end"], edit["line"]
        if (not _text(path, 512) or not re.fullmatch(r"src/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.rt", path)
                or any(type(n) is not int for n in (start, end, line))
                or not 0 <= start < end <= 65536 or not 1 <= line <= start + 1):
            return False
        spans = ranges.setdefault(path, [])
        if any(start < high and end > low for low, high in spans):
            return False
        spans.append((start, end))
    return True


def profile(focused):
    if focused:
        return dict(phases=1, parallelism=1, callLimit=4)
    return dict(phases=4, parallelism=2, callLimit=16)


_USAGE_FIELDS = {"callsUsed", "meteredCalls", "reportedTokens"}


def _usage_rows(rows, expected):
    if not isinstance(rows, list) or len(rows) != len(expected):
        return False
    for row, calls in zip(rows, expected):
        if (not isinstance(row, dict) or row.keys() != _USAGE_FIELDS
                or any(type(row[key]) is not int for key in _USAGE_FIELDS)
                or row["callsUsed"] != calls or not 0 <= row["meteredCalls"] <= calls
                or not 0 <= row["reportedTokens"] <= row["meteredCalls"] * (2**32 - 1)):
            return False
    return True


def _phase_usage(task, workers, focused):
    """The last phase owns every implementation, repair and review request."""
    if "phaseUsage" not in task:
        return not focused and "workerUsage" not in task
    usage = task["phaseUsage"]
    expected = [sum(workers[3:])] if focused else workers[:3] + [sum(workers[3:])]
    if (type(task.get("phases")) is not int or task["phases"] != len(expected)
            or not _usage_rows(usage, expected)
            or any(type(task.get(k)) is not int or sum(row[k] for row in usage) != task[k] for k in _USAGE_FIELDS)):
        return False
    if "workerUsage" not in task:
        return True
    rows = task["workerUsage"]
    return (_usage_rows(rows, workers) and (focused or rows[:3] == usage[:3])
            and all(rows[3][k] + rows[4][k] == usage[-1][k] for k in _USAGE_FIELDS))


def worker_totals(task):
    counts = task.get("workerCalls")
    return (isinstance(counts, list) and len(counts) == len(MISSION_WORKERS)
            and all(type(n) is int and 0 <= n <= limit for n, (_, limit) in zip(counts, MISSION_WORKERS))
            and type(task.get("callsUsed")) is int and sum(counts) == task["callsUsed"])


def valid_worker_calls(task):
    """Reconcile a live worker snapshot, including roles that have not started yet."""
    focused = task.get("phases") == 1
    return (worker_totals(task)
            and (not focused or (task.get("callLimit") == 4 and task["workerCalls"][:3] == [0, 0, 0]))
            and _phase_usage(task, task["workerCalls"], focused))


def _finished_workers(task, repairs, source_repaired):
    # Earlier checked engines recorded only the total. Never infer a split.
    if "workerCalls" not in task:
        return task["phases"] == 4 and "phaseUsage" not in task and "workerUsage" not in task
    if not valid_worker_calls(task):
        return False
    planner, source, boundary, implementer, reviewer = task["workerCalls"]
    return ((task["phases"] == 1 or min(planner, source, boundary) >= 1) and implementer == 1 + repairs
            and reviewer == 1 + repairs - int(source_repaired))


def _approved(task, prompt, calls, source_repaired, focused):
    required = profile(focused)
    required.update(id="mission", prompt=prompt, completed=required["phases"], status="completed",
                    reviewState="approved", callsUsed=calls)
    extra = {"runId", "repairs", "reviewNote", "reviewKey", "updated", "error",
             "meteredCalls", "reportedTokens", "dependencies", "outline", "workerCalls", "phaseUsage", "workerUsage"}
    if not isinstance(task, dict) or set(task) - required.keys() - extra:
        return False
    for key, value in required.items():
        if type(task.get(key)) is not type(value) or task[key] != value:
            return False
    if focused and ("outline" in task or task.get("dependencies") != [[]]):
        return False
    run = task.get("runId")
    repairs = task.get("repairs")
    note = task.get("reviewNote")
    # A failed local match consumes the one correction. The initial reviewer
    # call is skipped, but a fresh verdict is still required on the revision.
    minimum = (3 if source_repaired else 4 if repairs else 2) + (0 if focused else 3)
    return (isinstance(run, str) and re.fullmatch(r"[a-f0-9]{32}", run)
            and type(repairs) is int and repairs in (0, 1)
            and (not source_repaired or repairs == 1)
            and minimum <= calls <= required["callLimit"] and task.get("error", "") == ""
            and _finished_workers(task, repairs, source_repaired)
            and _text(note, 512) and not re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", note))


def mission_receipt(raw, prompt, calls, *, focused=False):
    try:
        result = json.loads(raw.decode(), object_pairs_hook=_unique_fields)
        if isinstance(result, dict) and set(result) == {"task", "reports", "sourceCheck"}:
            reports = result["reports"]
            check = result["sourceCheck"]
            if (type(calls) is int and isinstance(reports, list) and len(reports) == (1 if focused else 4)
                    and all(_text(report, 65536) for report in reports)
                    and _source_check(check)
                    and (not focused or len({e["path"] for e in check["edits"]}) == 1)
                    and _approved(result["task"], prompt, calls, check["repaired"], focused)):
                return result
    except (ValueError, RecursionError):
        pass
    raise RuntimeError("Could not confirm the approved mission and its provider requests.")

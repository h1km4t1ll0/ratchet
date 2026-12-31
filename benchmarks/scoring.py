"""Recompute the result from trial evidence. No model or agent is loaded here."""

import math

from protocol import BUDGET, decode, digests, encode, require
from cases import outputs, workspace
from outcomes import assess
from evidence import final_answer, supported

GRADED = ("passed", "wrong_result", "nonfinal")


def snapshot_result(task, changed, reply, snapshot):
    if snapshot is None:
        return None, None
    require(type(snapshot) is dict and set(snapshot) == {"files_sha256", "inputs_sha256", "changes"},
            "Invalid workspace snapshot")
    original = workspace(task, changed)
    require(snapshot["inputs_sha256"] == digests(original), "Wrong input bytes")
    changes = snapshot["changes"]
    writable = outputs(task) | {"maintenance": {"service.ini"}, "release": {"package.json"}}.get(task, set())
    require(type(changes) is dict and set(changes) <= writable, "Unexpected change")
    for name, value in changes.items():
        require(isinstance(value, str) and len(value.encode("utf-8")) <= 8192 and original.get(name) != value,
                "Invalid change")
    # Reconstruction stays in memory. An imported path never becomes a filesystem operation.
    final = {**original, **changes}
    require(snapshot["files_sha256"] == digests(final), "Output bytes disagree with the snapshot")
    return assess(task, original, changes, reply)


def tool_metrics(task, trace):
    if trace is None:
        return {"trace_ok": None, "actions": None, "failed_tools": None, "recovered_tools": None}
    require(type(trace) is list, "Invalid tool trace")
    paths = set(workspace(task)) | outputs(task) | {None}
    pending = set()
    errors = retries = 0
    for event in trace:
        require(type(event) is dict and set(event) == {"tool", "path", "success"}, "Invalid tool event")
        tool, path, success = event["tool"], event["path"], event["success"]
        require(isinstance(tool, str) and tool.isidentifier() and len(tool) <= 64
                and (path is None or isinstance(path, str)) and path in paths
                and (success is None or type(success) is bool), "Invalid tool fields")
        key = (tool, path)
        if success is False:
            errors += 1
            if path is not None and tool != "unknown":
                pending.add(key)
        elif success is True and key in pending:
            retries += 1
            pending.remove(key)
    return {"trace_ok": supported(task, trace), "actions": len(trace),
            "failed_tools": errors, "recovered_tools": retries}


def tokens(calls, reports):
    result = {}
    for meter in reports:
        require(type(meter) is dict and set(meter) == {"call", "reported_tokens"}, "Invalid usage data")
        call, count = meter["call"], meter["reported_tokens"]
        require(type(call) is int and 1 <= call <= calls and call not in result, "Invalid usage call")
        require(count is None or type(count) is int and 0 <= count <= 0xffffffff, "Invalid token count")
        result[call] = count
    if not calls or len(result) != calls or None in result.values():
        return None
    return sum(result.values())


def records(text, names):
    for line in text.split("\n"):
        tag, _, payload = line.partition(" ")
        if tag in names:
            yield tag, payload if tag == "BEGIN" else decode(payload)


def evaluate(trial, score):
    task, changed = trial["case"], trial["changed"]
    require(isinstance(score, dict) and score.get("case") == task and score.get("changed") is changed,
            "Result for a different trial")
    require({"seconds", "text", "trace", "snapshot"} <= score.keys(), "Incomplete score")
    duration, reply = score["seconds"], score["text"]
    require(isinstance(reply, str) and (duration is None or type(duration) in (float, int)
            and math.isfinite(duration) and duration >= 0), "Invalid duration or answer")
    if duration is not None and duration > BUDGET["limit_seconds"]:
        return {"status": "over_budget"}
    if trial["agent"] == "ratchet":
        require(type(score.get("completed")) is bool and "reason" not in score, "Expected Ratchet evidence")
        final = final_answer(score["completed"], reply)
        terminal = "final" if final else "incomplete"
    else:
        require("reason" in score and "completed" not in score, "Expected reference evidence")
        reason = score["reason"]
        require(reason is None or isinstance(reason, str), "Invalid terminal reason")
        final = bool(reply.strip()) and reason == "final_message"
        known = ("round_limit", "provider_unavailable", "task_exception", "provider_failure")
        terminal = "final" if final else reason if reason in known else "other_or_unknown"
    files_ok, exact = snapshot_result(task, changed, reply, score["snapshot"])
    objective = None if files_ok is None else files_ok and exact is not False
    if files_ok is None:
        status = "no_snapshot"
    elif not final:
        status = "nonfinal"
    else:
        status = "passed" if objective else "wrong_result"
    return dict(status=status, terminal=terminal, objective_ok=objective, files_ok=files_ok, exact_reply_ok=exact,
                agent_seconds=duration, **tool_metrics(task, score["trace"]))


def measure(trial, log, events, exit_code):
    require(type(exit_code) is int and -255 <= exit_code <= 255, "Invalid process exit")
    if exit_code:
        return {"status": "driver_error", "exit_code": exit_code}
    attempts, usage = [], []
    for tag, data in records(events, {"TRIAL", "USAGE"}):
        (attempts if tag == "TRIAL" else usage).append(data)
    require(encode(attempts) == encode([trial]), "Mismatched or missing trial identity")
    expected = [trial["agent"], trial["case"]] + (["--changed"] if trial["changed"] else [])
    transcript = list(records(log, {"BEGIN", "MODEL", "PARTIAL", "SCORE", "TIMEOUT"}))
    require(len(transcript) >= 2 and transcript[0][0] == "BEGIN" and transcript[0][1].split() == expected,
            "Mismatched or missing turn marker")
    tag, result = transcript[-1]
    require(tag in ("SCORE", "TIMEOUT"), "Missing final result")
    middle = transcript[1:-1]
    if tag == "TIMEOUT" and trial["agent"] == "reference" and middle and middle[-1][0] == "PARTIAL":
        middle.pop()
    for kind, data in middle:
        require(kind == "MODEL" and type(data) is dict and set(data) == {"bytes", "tools"}
                and type(data["bytes"]) is int and data["bytes"] > 0
                and type(data["tools"]) is int and data["tools"] >= 0, "Unexpected or malformed event")
    calls = len(middle)
    cost = {"calls": calls, "tokens": tokens(calls, usage)}
    if calls > BUDGET["call_limit"]:
        return dict(cost, status="over_budget")
    if tag == "TIMEOUT":
        require(type(result) is dict and result.get("case") == trial["case"]
                and result.get("changed") is trial["changed"]
                and result.get("limit_seconds") == trial["limit_seconds"], "Invalid timeout")
        return dict(cost, status="timeout")
    require(calls > 0, "No model calls for this score")
    return {**cost, **evaluate(trial, result)}

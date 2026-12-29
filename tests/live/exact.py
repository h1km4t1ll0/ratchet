"""Summarize literal-answer turns without treating file integrity as task success."""

import json
import math
import sys
from hashlib import sha256

from cases import cases, exact_reply, workspace, writable
from evidence import final_answer, supported
from regress import same, unique


def action_counts(trace):
    if trace is None:
        return {"actions": None, "successful": None}
    if not isinstance(trace, list):
        raise ValueError("Invalid trace")
    for step in trace:
        if not isinstance(step, dict) or set(step) != {"tool", "path", "success"}:
            raise ValueError("Invalid trace fields")
        if not isinstance(step["tool"], str) or not step["tool"].isidentifier():
            raise ValueError("Invalid action")
        if step["path"] is not None and not isinstance(step["path"], str):
            raise ValueError("Invalid path")
        if step["success"] is not None and type(step["success"]) is not bool:
            raise ValueError("Invalid action outcome")
    return {"actions": len(trace), "successful": sum(step["success"] is True for step in trace)}


def files_ok(case, changed, snapshot):
    if snapshot is None:
        return False
    expected = {name: sha256(value.encode("utf-8")).hexdigest() for name, value in workspace(case, changed).items()}
    if not isinstance(snapshot, dict) or snapshot.get("inputs_sha256") != expected:
        raise ValueError("Wrong starting files")
    return snapshot.get("files_sha256") == expected and snapshot.get("changes") == {}


def summarize(agent, case, changed, calls, row, timed_out=False):
    """For read-only exact tasks. Unknown evidence stays unknown, even on a right guess."""
    if agent not in ("ratchet", "reference") or case not in cases or writable(case):
        raise ValueError("Expected a read-only task")
    if type(changed) is not bool or exact_reply(case, "", changed) is None:
        raise ValueError("No frozen exact answer")
    if any(not isinstance(call, dict) or set(call) != {"bytes", "tools"}
           or any(type(n) is not int for n in call.values())
           or call["bytes"] <= 0 or call["tools"] < 0 for call in calls):
        raise ValueError("Invalid model request")
    data = {"agent": agent, "case": case, "changed": changed, "model_requests": len(calls)}
    if row is not None:
        required = {"trace", "trace_ok", "snapshot"}
        if not timed_out:
            required.update(("text", "ok", "exact_reply_ok", "actions"))
            required.update(("completed", "answered") if agent == "ratchet" else ("reason",))
        if not isinstance(row, dict) or not required.issubset(row):
            raise ValueError("Missing evidence")
        if row.get("case") != case or row.get("changed") is not changed:
            raise ValueError("Result does not match the started task")
        data.update(action_counts(row["trace"]))
        if supported(case, row["trace"]) is not row["trace_ok"]:
            raise ValueError("Incorrect action evidence")
    if timed_out:
        if row is not None and set(row) != {"case", "changed", "trace", "trace_ok", "snapshot"}:
            raise ValueError("Timeout cannot contain a final grade")
        return dict(data, status="timeout")
    if not isinstance(row, dict) or not isinstance(row.get("text"), str):
        raise ValueError("Missing final record")
    artifacts = files_ok(case, changed, row["snapshot"])
    exact = exact_reply(case, row["text"], changed)
    if row["exact_reply_ok"] is not exact or row["ok"] is not artifacts:
        raise ValueError("Incorrect response or artifact grade")
    if agent == "ratchet":
        if row.get("trace") is None:
            raise ValueError("Missing chat trace")
        if type(row.get("completed")) is not bool:
            raise ValueError("Missing completion flag")
        answered = final_answer(row["completed"], row["text"])
        if row["answered"] is not answered or not same(row["actions"], [e["tool"] for e in row["trace"]]):
            raise ValueError("Incorrect completion or action list")
    else:
        # The last message can be an operational notice. The explicit
        # termination code outranks a nonempty string, including a round cap.
        reason = row.get("reason")
        # Do not echo arbitrary messages from an external driver.
        data["reason"] = reason if reason in (None, "round_limit", "provider_unavailable") else "other"
        answered = reason is None and bool(row["text"].strip())
    seconds = row.get("seconds")
    if seconds is not None and (type(seconds) not in (int, float) or not math.isfinite(seconds) or seconds < 0):
        raise ValueError("Invalid duration")
    passed = artifacts and answered and exact and row["trace_ok"] is True
    return dict(data, status="pass" if passed else "failed", files=artifacts, evidence=row["trace_ok"],
                answered=answered, exact=exact, wrong_answer=answered and not exact, seconds=seconds)


def turns(lines):
    pending = None
    started = False
    calls = []
    absent = object()
    partial = absent
    for line in lines:
        tag, _, payload = line.rstrip().partition(" ")
        if tag == "BEGIN":
            parts = payload.split()
            if pending or len(parts) not in (2, 3) or parts[2:] not in ([], ["--changed"]):
                raise ValueError("Invalid turn start")
            started = True
            pending = parts[0], parts[1], len(parts) == 3
            continue
        if not pending or tag not in ("MODEL", "PARTIAL", "TIMEOUT", "SCORE"):
            raise ValueError("Unexpected event")
        row = json.loads(payload, object_pairs_hook=unique)
        if not isinstance(row, dict) and (tag != "PARTIAL" or row is not None):
            raise ValueError("Expected event object")
        if tag == "MODEL" and partial is absent:
            calls.append(row)
        elif tag == "PARTIAL" and partial is absent:
            partial = row
        elif tag == "SCORE" and partial is absent:
            yield summarize(*pending, calls, row)
            pending, calls = None, []
        elif tag == "TIMEOUT":
            matched = {"case": pending[1], "changed": pending[2], "limit_seconds": 600}
            legacy = same(row, {"case": pending[1], "limit_seconds": 1800})
            socket_timeout = pending[0] == "ratchet" and any(
                same(row, dict(matched, op=op)) for op in ("chat", "messages"))
            if not (legacy or same(row, matched) or socket_timeout):
                raise ValueError("Mismatched timeout")
            if not legacy and partial is not absent and pending[0] != "reference":
                raise ValueError("Unexpected partial report")
            diagnostic = None if partial is absent else partial
            yield dict(summarize(*pending, calls, diagnostic, timed_out=True), limit_seconds=row["limit_seconds"])
            pending, calls, partial = None, [], absent
        else:
            raise ValueError("Unexpected event order")
    if not started:
        raise ValueError("No recorded turns")
    if pending:
        raise ValueError("Interrupted turn has no final record")


if __name__ == "__main__":
    for result in turns(sys.stdin):
        print(json.dumps(result, allow_nan=False))

"""Recompute the two phases from isolated, redacted pair events."""

import json
import math
import re
import sys

from booking import CHAT
from pair_files import operands
from exact import summarize
from regress import same, unique


def events(lines):
    for line in lines:
        tag, _, raw = line.rstrip().partition(" ")
        if tag in {"PAIR", "PHASE", "RESTART", "SKIP"}:
            yield tag, raw
        else:
            body = json.loads(raw, object_pairs_hook=unique)
            if not isinstance(body, dict) and (tag != "PARTIAL" or body is not None):
                raise ValueError("Invalid event")
            yield tag, body


def binding(row, repeat, require_receipt, case):
    data = row.get("binding")
    if data is None:
        return None
    fields = {"tool", "proof", "value", "output"}
    if require_receipt:
        fields.add("receipt")
    if not isinstance(data, dict) or set(data) != fields:
        raise ValueError("Unexpected installation evidence")
    if not isinstance(data["tool"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", data["tool"]):
        raise ValueError("Unexpected tool name")
    if not isinstance(data["proof"], str) or not re.fullmatch("[0-9a-f]{64}", data["proof"]):
        raise ValueError("Invalid proof identity")
    if require_receipt and (not row.get("installed_before") or not isinstance(data["receipt"], str)
                            or data["receipt"] != row.get("generation_sha256")):
        raise ValueError("Action receipt does not identify this installation")
    path, value, output = operands(case, repeat)
    if data["value"] != value or data["output"] != output:
        raise ValueError("Stale calculation")
    expected = [{"tool": "read", "path": path, "success": True},
                {"tool": "run_tool" if repeat else "preview_tool", "path": None, "success": True}]
    if not same(row["trace"], expected):
        raise ValueError("Missing or stale tool trace")
    return data["tool"], data["proof"]


def take(stream, expected=None):
    item = next(stream, None)
    if item is None or (expected is not None and not same(item, expected)):
        raise ValueError("Incomplete or out-of-order record")
    return item


def phase(stream, agent, case, repeat, require_receipt=False):
    take(stream, ("PHASE", "offline" if repeat else "first"))
    calls = []
    attempts = 0
    tag, body = take(stream)
    while tag in ("MODEL", "BLOCKED"):
        if tag == "MODEL" and not repeat:
            calls.append(body)
        elif tag == "BLOCKED" and repeat and set(body) == {"post"} and type(body["post"]) is bool:
            attempts += 1
        else:
            raise ValueError("Wrong model configuration")
        tag, body = take(stream)
    partial = None
    if tag == "PARTIAL":
        partial = body
        tag, body = take(stream)
        if tag != "TIMEOUT":
            raise ValueError("Unexpected grade for partial evidence")
    if tag == "TIMEOUT":
        if not same(body, {"limit_seconds": 180 if repeat else 1800}):
            raise ValueError("Unexpected timeout")
        return {**summarize(agent, case, repeat, calls, partial, True), **body, "blocked": attempts}, None
    if tag != "SCORE":
        raise ValueError("Missing grade")
    if type(body.get("seconds")) not in (int, float):
        raise ValueError("Missing elapsed time")
    score = summarize(agent, case, repeat, calls, body)
    score["blocked"] = attempts
    if agent == "ratchet":
        if body.get("chat") != CHAT or body.get("history_checked") is not repeat:
            raise ValueError("Chat history mismatch")
        if type(body.get("installed_before")) is not bool or type(body.get("approved")) is not bool:
            raise ValueError("Missing approval state")
        witness = binding(body, repeat, require_receipt, case)
        elapsed = body.get("approval_seconds")
        if elapsed is not None and (repeat or type(elapsed) not in (int, float) or not math.isfinite(elapsed) or elapsed < 0):
            raise ValueError("Unexpected approval time")
        if body["approved"] and (repeat or body["installed_before"] or not witness or elapsed is None):
            raise ValueError("Invalid approval")
        installed = body["installed_before"] if repeat else body["approved"]
        generation = body.get("generation_sha256")
        if installed:
            if not witness or not isinstance(generation, str) or not re.fullmatch("[a-f0-9]{64}", generation):
                raise ValueError("Missing installation identity")
        elif generation is not None:
            raise ValueError("Unexpected installation identity")
        score.update(approved=body["approved"], approval_seconds=elapsed)
        return score, (witness, generation) if installed else None
    if (not same(body.get("chat"), 1) or body.get("task") != ("bench2" if repeat else "bench1")
            or type(body.get("process")) is not int or body["process"] <= 0):
        raise ValueError("Unexpected task or chat")
    return score, body["process"]


def evaluate(lines):
    stream = iter(events(lines))
    header = take(stream)
    # The original archive predates action markers. Preserve its grades
    # without treating old events as evidence of this additional check.
    current = header in (("PAIR", "ratchet booking/2"), ("PAIR", "ratchet shares/2"))
    if not current and header not in (("PAIR", "ratchet booking"), ("PAIR", "reference booking"),
                                      ("PAIR", "reference shares")):
        raise ValueError("Unknown task or agent")
    agent = header[1].split()[0]
    case = header[1].split()[1].split("/")[0]
    first, before = phase(stream, agent, case, False)
    result = {"agent": agent, "first": first}
    if first["status"] == "timeout":
        take(stream, ("SKIP", "first_timeout"))
        result["unattempted"] = "first_timeout"
    elif not first["files"]:
        take(stream, ("SKIP", "fixture_update"))
        result["unattempted"] = "fixture_update"
    else:
        take(stream, ("RESTART", "offline"))
        second, after = phase(stream, agent, case, True, require_receipt=current)
        result["repeat"] = second
        if second["status"] != "timeout":
            if agent == "reference" and before == after:
                raise ValueError("Process was not replaced")
            offline = second["status"] == "pass" and second["blocked"] == 0
            result["offline_success"] = offline
            result["verified_reuse"] = None
            if agent == "ratchet":
                result["verified_reuse"] = bool(first["status"] == "pass" and offline and before and before == after)
                if current:
                    result["receipt_matches_installation"] = after is not None
    if next(stream, None) is not None:
        raise ValueError("Trailing evidence")
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(evaluate(sys.stdin), allow_nan=False))
    except (ValueError, KeyError, TypeError, RecursionError, OverflowError):
        print("Invalid or incomplete pair, no score.", file=sys.stderr)
        sys.exit(2)

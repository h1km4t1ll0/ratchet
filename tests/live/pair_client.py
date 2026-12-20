"""One chat turn from a disposable client with its own private session file."""

import hashlib
import json
from pathlib import Path
import re
import sys
import time

from booking import CHAT, PROMPT, inputs
from cases import exact_reply, seed
from evidence import final_answer, ratchet_trace, supported
from ratchet_api import Client
from recorder import assess
from regress import unique

CASE = "booking"
ROOT = Path("/test")
SESSION = Path("/control/session")


def history(rows):
    return hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()


def proof(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value) is not None


def evidence(rows, repeat, installed=None):
    """Return the public binding and a private approval token from one parse."""
    roles = ["user", "action", "observation", "action", "observation"]
    roles += ["assistant"] if repeat else ["plan", "assistant"]
    if [m["role"] for m in rows] != roles or rows[0]["content"] != PROMPT:
        return None
    events = rows[1:5]
    if rows[0].get("local") is not True or not exact_reply(CASE, rows[-1]["content"], repeat):
        return None
    try:
        read, run = [json.loads(m["content"], object_pairs_hook=unique) for m in events[::2]]
    except (ValueError, TypeError, RecursionError):
        return None
    if not isinstance(read, dict) or not isinstance(run, dict):
        return None
    value, output = [m["content"] for m in events[1::2]]
    if read.get("tool") != "read" or read.get("path") != "booking.txt" or read.get("quantity") is not True:
        return None
    if value != inputs(repeat)["booking.txt"].strip() or output != str(int(value) * 24):
        return None
    name = run.get("path")
    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", name):
        return None
    token = None
    if repeat:
        if run.get("tool") != "run_tool" or not proof(run.get("proof")):
            return None
        # A fresh-looking number and even the same program can come from a
        # different installation. Compare the action's own public marker.
        receipt = run.get("receipt")
        if not proof(receipt) or not installed or installed.get(name) != receipt:
            return None
        digest = run["proof"]
    else:
        if run.get("tool") != "preview_tool" or "receipt" in run:
            return None
        try:
            plan = json.loads(rows[-2]["content"], object_pairs_hook=unique)
        except (ValueError, TypeError, RecursionError):
            return None
        if not isinstance(plan, dict):
            return None
        token = plan.get("token")
        script = plan.get("script")
        if (plan.get("local") is not True or plan.get("kind") != "tool" or plan.get("title") != name
                or not proof(plan.get("proof")) or plan.get("sample") != output or plan.get("example") != value
                or not isinstance(token, str) or not re.fullmatch("tool-[0-9]{1,20}", token)
                or not isinstance(script, str) or not script.strip() or plan.get("outputCheck") != "input"):
            return None
        digest = plan["proof"]
    binding = {"tool": name, "proof": digest, "value": value, "output": output}
    if repeat:
        binding["receipt"] = receipt
    return binding, token


def installation(client, name):
    current = client.request("reviewToolRemoval", id=name)
    generation = current["generation"]
    if current["id"] != name or not re.fullmatch("[0-9a-f]{32}", generation):
        raise ValueError("Invalid installation identity")
    return hashlib.sha256(generation.encode("ascii")).hexdigest()


def main(repeat):
    if repeat:
        control = json.loads(SESSION.read_text())
        client = Client(180, control["cookie"])
        if not assess(CASE, "", ROOT, True)["ok"]:
            raise ValueError("Missing updated input")
        previous = client.request("messages", id=CHAT)
        if not previous or history(previous) != control["history"]:
            raise ValueError("Chat history did not survive the restart")
    else:
        seed(ROOT, False, CASE)
        client = Client(1800)
        client.setup()
        previous = []
    before = client.request("state")["custom"]
    installed = {name: installation(client, name) for name in before}
    started = time.monotonic()
    completed = True
    try:
        answer = client.request("chat", id=CHAT, input=PROMPT, access="ask")
    except RuntimeError as err:
        answer, completed = str(err), False
    elapsed = time.monotonic() - started
    messages = client.request("messages", id=CHAT)
    if messages[:len(previous)] != previous:
        raise ValueError("The history prefix changed")
    rows = messages[len(previous):]
    trace = ratchet_trace(CASE, rows)
    checked, token = evidence(rows, repeat, installed) or (None, None)
    approved = False
    approval_time = None
    if (not repeat and checked and token and completed and exact_reply(CASE, answer, False)
            and checked["tool"] not in before):
        started = time.monotonic()
        client.request("decidePlan", id=CHAT, token=token, decision="save")
        approval_time = time.monotonic() - started
        approved = checked["tool"] in client.request("state")["custom"]
    generation = None
    if approved or (repeat and checked and checked["tool"] in installed):
        generation = installation(client, checked["tool"])
        if repeat and generation != installed[checked["tool"]]:
            raise ValueError("Installation changed during execution")
    if not repeat:
        with SESSION.open("x") as out:
            json.dump({"cookie": client.cookie, "history": history(client.request("messages", id=CHAT))}, out)
    print("SCORE", json.dumps({
        "case": CASE, "changed": repeat, "chat": CHAT, "history_checked": repeat,
        **assess(CASE, answer, ROOT, repeat),
        "text": answer, "completed": completed, "answered": final_answer(completed, answer),
        "exact_reply_ok": exact_reply(CASE, answer, repeat), "seconds": round(elapsed, 3),
        "trace": trace, "actions": [item["tool"] for item in trace], "trace_ok": supported(CASE, trace),
        "binding": checked, "generation_sha256": generation,
        "installed_before": bool(checked and checked["tool"] in before),
        "approved": approved, "approval_seconds": round(approval_time, 3) if approval_time is not None else None,
    }), flush=True)


if __name__ == "__main__":
    if sys.argv[1:] not in (["first"], ["offline"]):
        raise SystemExit("Expected first or offline")
    main(sys.argv[1] == "offline")

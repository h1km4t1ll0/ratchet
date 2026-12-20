"""Drive one fresh, local Ratchet installation. Never point at a user namespace."""

import http.client
import json
import os
import secrets
import sys
import time
from pathlib import Path

from cases import cases, exact_reply, seed, workspace, writable
from recorder import assess
from evidence import byte_receipt, export_attempts, export_receipt, final_answer, ratchet_trace, supported

case = sys.argv[1]
changed = sys.argv[2:] == ["--changed"]
root = Path(os.environ["RATCHET_WORK"])
assert not any(root.iterdir())
seed(root, changed, case)
cookie = ""
SOCKET_TIMEOUT = 600


def call(op, **fields):
    global cookie
    conn = http.client.HTTPConnection("127.0.0.1", int(os.environ["BENCH_PORT"]), timeout=SOCKET_TIMEOUT)
    try:
        conn.request(
            "POST",
            "/api",
            json.dumps(dict(op=op, **fields)),
            {
                "X-Ratchet": "1",
                "Content-Type": "application/json",
                "Cookie": cookie,
            },
        )
        response = conn.getresponse()
        cookie = response.getheader("set-cookie", cookie).split(";")[0]
        result = json.loads(response.read())
    except TimeoutError:
        # The engine may still be writing. Never grade an unsettled turn.
        if op not in ("chat", "messages"):
            raise
        record = {"case": case, "changed": changed, "limit_seconds": SOCKET_TIMEOUT, "op": op}
        print("TIMEOUT", json.dumps(record), flush=True)
        sys.exit(0)
    finally:
        conn.close()
    if "error" in result:
        raise RuntimeError(result["error"])
    return result["data"]


assert call("me")["setup"]
call("bootstrap", username="root", password=secrets.token_hex(22))
call(
    "config",
    provider="local",
    model="Qwen3.5-0.8B",
    token="",
    steps="6",
    tools="read,list,search,write,edit,skill",
)
started = time.monotonic()
completed = True
try:
    text = call(
        "chat", id="bench1", input=cases[case], access="ask" if case in ("caption", "packing", "parcel") else "full" if writable(case) else "read"
    )
except RuntimeError as err:
    completed = False
    text = str(err)
elapsed = time.monotonic() - started
messages = call("messages", id="bench1")
trace = ratchet_trace(case, messages)
# Diagnostic only. Do not change the frozen score or expose arbitrary event data.
print("BYTE_RECEIPT", json.dumps(byte_receipt(workspace(case, changed), messages, text)), file=sys.stderr)
print(
    "SCORE",
    json.dumps(
        {
            "case": case,
            "changed": changed,
            **assess(case, text, root, changed),
            "text": text,
            "actions": [entry["tool"] for entry in trace],
            "completed": completed,
            "answered": final_answer(completed, text),
            "receipt": export_receipt(case, messages),
            "export_attempts": export_attempts(case, messages, changed),
            "trace": trace,
            "trace_ok": supported(case, trace),
            "exact_reply_ok": exact_reply(case, text, changed),
            "seconds": round(elapsed, 2),
        }
    ),
    flush=True,
)

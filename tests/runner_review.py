"""Run in the isolated test runner's network namespace after startup.

Use two actual verifier-produced executables. No receipts or SDK replies
come from this client. Mismatched pins stop after the verdict. An ambiguous
request must close before any receipt, even on a cache hit.
"""

import json
import re
import socket
import time


def request(source, mode, reviewed=None):
    payload = {"source": source, "mode": mode}
    if reviewed is not None:
        payload["reviewed"] = reviewed
    for attempt in range(20):
        try:
            conn = socket.create_connection(("127.0.0.1", 7881), timeout=3)
            break
        except ConnectionRefusedError:
            if attempt == 19:
                raise
            time.sleep(0.25)
    with conn:
        conn.settimeout(270)
        conn.sendall(json.dumps(payload).encode() + b"\n")
        with conn.makefile("rb") as stream:
            receipt = json.loads(stream.readline())
            if (set(receipt) != {"verdict", "sha256"} or receipt["verdict"] != "passed"
                    or not re.fullmatch("[0-9a-f]{64}", receipt["sha256"])):
                raise AssertionError(receipt)
            return receipt["sha256"], [json.loads(line) for line in stream]


def reject_ambiguous(source, reviewed):
    # Both programs are already cached. There is no reason to start a proof
    # or emit even the first frame for an invalid request.
    fields = json.dumps({"source": source, "mode": "run", "reviewed": reviewed})[:-1]
    for extra in ['"reviewed":null', '"reviewed":""', '"Mode":"verify"', '"source":"other"', '"extra":false']:
        with socket.create_connection(("127.0.0.1", 7881), timeout=10) as conn:
            conn.sendall((fields + "," + extra + "}\n").encode())
            if conn.recv(1):
                raise AssertionError("runner accepted ambiguous fields")
    print("PASS  five ambiguous requests refused before a cached verdict")


def reject_false_contract(prefix):
    source = prefix + """fn main() { println!("{}", deny()); }
#[total]
fn deny() -> bool ensures { result ≡ false } { true }
"""
    with socket.create_connection(("127.0.0.1", 7881), timeout=270) as conn:
        conn.sendall(json.dumps({"source": source, "mode": "run"}).encode() + b"\n")
        with conn.makefile("rb") as stream:
            frames = [json.loads(line) for line in stream]
    if len(frames) != 1 or set(frames[0]) != {"build"} or "error: `deny` has goals" not in frames[0]["build"]:
        raise AssertionError(frames)
    print("PASS  a false postcondition produced only a proof failure")


def main():
    prefix = '#![targets("x86_64-linux")]\n#![dialect(Rust)]\nmod hex;\n#[unconfined]\n'
    first = prefix + 'fn main() { println!("first"); }\n'
    second = prefix + 'fn main() { println!("second"); }\n'
    original, lines = request(first, "verify")
    if lines:
        raise AssertionError("verify executed a program")
    new, lines = request(second, "run", original)
    if new == original or lines:
        raise AssertionError("expected a distinct verdict and no output on a cold mismatch")
    for other in (original, "", new[:63]):
        if request(second, "run", other) != (new, []):
            raise AssertionError("a cache hit ignored the reviewed digest")
    reject_ambiguous(second, original)
    reject_false_contract(prefix)
    for source, digest, line in ((first, original, "first"), (second, new, "second")):
        if request(source, "run", digest) != (digest, [{"line": line}, {"done": True}]):
            raise AssertionError("the matching executable must run normally")
    print("PASS  two real Rattle verdicts, matching executions and cold and cached preview mismatches")


if __name__ == "__main__":
    main()

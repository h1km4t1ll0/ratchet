"""Run in the isolated test runner's network namespace after startup.

Use two actual verifier-produced executables. No receipts or SDK replies
come from this client. Each rejected request must stop after the verdict.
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
    for source, digest, line in ((first, original, "first"), (second, new, "second")):
        if request(source, "run", digest) != (digest, [{"line": line}, {"done": True}]):
            raise AssertionError("the matching executable must run normally")
    print("PASS  two real Rattle verdicts, matching executions and cold and cached preview mismatches")


if __name__ == "__main__":
    main()

"""Negative wire tests for the compiled engine. These tests never issue a proof.

Both peers are synthetic and run on loopback in an offline container. The
runner peer only sends invalid exchanges. No program can be built or started.
Positive proofs and real runner executions belong to tests/integration.mjs.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import StreamRequestHandler, TCPServer
import subprocess
from threading import Thread


class EmptySettings(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        operation = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["op"]
        if operation not in ("get", "load-settings"):
            self.send_error(400)
            return
        body = b'{"value":""}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class InvalidReply(StreamRequestHandler):
    def handle(self):
        self.server.mode = json.loads(self.rfile.readline(65536))["mode"]
        self.wfile.write(self.server.reply)


def frame(**fields):
    return json.dumps(fields).encode() + b"\n"


def cases():
    digest = "f" * 64
    verdict = frame(verdict="passed", sha256=digest)
    yield "extra verdict field", "verify", frame(verdict="passed", sha256=digest, error="failure")
    yield "truncated verdict", "verify", verdict[:-1]
    yield "short digest", "verify", frame(verdict="passed", sha256=digest[1:])
    yield "non-hex digest", "verify", frame(verdict="passed", sha256="z" + digest[1:])
    yield "negative verdict", "verify", frame(verdict="failed", sha256=digest)
    output = verdict + frame(line="incomplete output")
    for value in (False, None, 1, "true", [], {}):
        yield f"invalid completion {value!r}", "run", output + frame(done=value)
    yield "mixed completion", "run", output + frame(done=True, line="not a terminal frame")
    yield "truncated completion", "run", output + frame(done=True)[:-1]
    yield "mixed output", "run", verdict + frame(line="partial", verdict="failed") + frame(done=True)
    yield "wrong line type", "run", verdict + frame(line=False) + frame(done=True)
    yield "missing completion", "run", output
    yield "output resembling completion", "run", output + frame(line='{"done":true}')


def main():
    failures = []
    with HTTPServer(("127.0.0.1", 0), EmptySettings) as settings, TCPServer(("127.0.0.1", 0), InvalidReply) as peer:
        for server in (settings, peer):
            Thread(target=server.serve_forever, daemon=True).start()
        env = dict(os.environ, RATCHET_DB_URL=f"http://127.0.0.1:{settings.server_port}/rpc",
                   RATCHET_RUNNER=f"127.0.0.1:{peer.server_address[1]}")
        for label, mode, reply in cases():
            peer.reply = reply
            peer.mode = None
            op = "verifyScript" if mode == "verify" else "previewScript"
            request = json.dumps({"op": op, "script": "fn run() {}"})
            result = subprocess.run(["/engine", "api", request], env=env, capture_output=True, timeout=10)
            expected = b"Invalid Rattle verdict." if mode == "verify" else b"Invalid Rattle runner frame."
            if label in ("missing completion", "output resembling completion"):
                expected = b"The Rattle runner stopped execution."
            if peer.mode != mode or result.returncode != 1 or result.stdout or result.stderr.strip() != expected:
                failures.append((label, peer.mode, result.returncode, result.stderr[:120]))
        for server in (settings, peer):
            server.shutdown()
    if failures:
        raise AssertionError(failures)
    print(f"PASS  rejected {len(list(cases()))} malformed runner exchanges")


if __name__ == "__main__":
    main()

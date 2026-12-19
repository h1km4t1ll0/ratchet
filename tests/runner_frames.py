"""Negative wire tests for the compiled engine. These tests never issue a proof.

Both peers are synthetic and run on loopback in an offline container. The
runner peer sends malformed frames or a mismatched identity. No program runs.
Positive proofs and real runner executions belong to tests/integration.mjs.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import StreamRequestHandler, TCPServer
import subprocess
from threading import Thread


class TestSettings(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        operation = request["op"]
        if hasattr(self.server, "plan"):
            if operation not in ("get", "list", "load-settings"):
                self.server.changes.append((operation, request.get("k")))
        if operation not in ("get", "load-settings") and not hasattr(self.server, "plan"):
            self.send_error(400)
            return
        body = b'{"value":""}'
        if hasattr(self.server, "plan") and request.get("k") == "sessions/review":
            body = json.dumps({"value": self.server.plan}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class InvalidReply(StreamRequestHandler):
    def handle(self):
        request = json.loads(self.rfile.readline(65536))
        self.server.mode = request["mode"]
        self.server.reviewed = request.get("reviewed")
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


def exercise_previews(settings, peer, env):
    reviewed = "3" * 64
    different = "4" * 64
    tool = dict(token="preview", title="report_length", kind="tool",
                script='fn transform(input: &str) -> String { input.to_string() }',
                proof=reviewed, example="sample", sample="sample")
    job = dict(token="preview", title="Daily", offset="0", prompt="report", cron="0 8 * * *",
               script='fn run() { println!("sample"); }', proof=reviewed, sample="sample")
    request = dict(id="review", token="preview", decision="save", input="sample", proof=different)
    # Both the caller and the current runner claim the new digest. Only
    # the server's pending plan identifies the reviewed executable.
    for label, card, op in [
        ("tool trial", tool, "tryTool"),
        ("tool install", tool, "decidePlan"),
        ("schedule approval", job, "decidePlan"),
    ]:
        settings.plan = json.dumps(dict(role="plan", content=json.dumps(card))) + "\n"
        settings.changes = []
        peer.mode = None
        peer.reviewed = None
        peer.reply = frame(verdict="passed", sha256=different) + frame(line="sample") + frame(done=True)
        payload = dict(request, op=op, title=card["title"], script=card["script"], cron="0 9 * * *")
        result = subprocess.run(["/engine", "api", json.dumps(payload)], env=env, capture_output=True, timeout=10)
        if (peer.mode != "run" or peer.reviewed != reviewed or settings.changes
                or result.returncode != 1 or result.stdout
                or not result.stderr.startswith(b"The verified program changed since preview.")):
            raise AssertionError((label, peer.mode, peer.reviewed, settings.changes, result.stderr[:128]))
    print("PASS  refused changed program identities for tool trials, installations and unchanged schedules")


def main():
    failures = []
    with HTTPServer(("127.0.0.1", 0), TestSettings) as settings, TCPServer(("127.0.0.1", 0), InvalidReply) as peer:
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
        exercise_previews(settings, peer, env)
        for server in (settings, peer):
            server.shutdown()
    if failures:
        raise AssertionError(failures)
    print(f"PASS  rejected {len(list(cases()))} malformed runner exchanges")


if __name__ == "__main__":
    main()

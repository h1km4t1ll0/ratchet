"""Probe the benchmark socket against a scripted loopback HTTP peer, without a model."""

from contextlib import contextmanager
from http.client import HTTPResponse
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
from threading import Event, Thread
import time
import unittest


MODEL = "Qwen3.5-0.8B"
JSON = "application/json; charset=utf-8"
SSE = "text/event-stream; charset=utf-8"


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


class LocalReply(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 5

    def log_message(self, *_):
        pass

    def respond(self):
        length = int(self.headers.get("Content-Length", "0"))
        self.server.requests.append((self.command, self.path, self.rfile.read(length)))
        status, kind, parts, advance = self.server.reply
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        for index, chunk in enumerate(parts):
            self.wfile.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
            self.wfile.flush()
            # Do not let TCP coalesce the next fragment with this one. The
            # downstream reader must see these bytes before we send any more.
            if index + 1 < len(parts):
                if not advance.wait(5):
                    return
                advance.clear()
        self.wfile.write(b"0\r\n\r\n")

    do_GET = do_POST = respond


class UsageEndpoint(unittest.TestCase):
    @contextmanager
    def proxy(self, enabled=True, *, matched=False):
        script = Path(__file__).with_name("model.mjs")
        self.models, self.observations = [], []
        with tempfile.TemporaryDirectory() as work, HTTPServer(("127.0.0.1", 0), LocalReply) as server:
            self.path = Path(work) / "llm.sock"
            self.server = server
            server.requests = []
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
            env = dict(os.environ, BENCH_SOCKET=work, BENCH_MODEL_PORT=str(server.server_port))
            env.pop("BENCH_USAGE", None)
            env.pop("BENCH_MATCHED", None)
            if enabled:
                env["BENCH_USAGE"] = "1"
            if matched:
                env["BENCH_MATCHED"] = "1"
            process = subprocess.Popen(["node", str(script)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            try:
                thread.start()
                ready = self.path.with_name(f"llm.{process.pid}.ready")
                deadline = time.monotonic() + 10
                while not ready.is_file():
                    self.assertIsNone(process.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.01)
                self.assertTrue(self.path.is_socket())
                self.assertEqual(ready.read_bytes(), b"")
                self.discovery()
                yield
                self.discovery()
                self.assertIsNone(process.poll())
            finally:
                process.terminate()
                try:
                    out, err = process.communicate(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.communicate()
                    raise
                finally:
                    server.shutdown()
                    thread.join()
        # Exact streams reject any extra prompt, tool name, header, response
        # body or diagnostic, even for malformed usage or a failed HTTP reply.
        self.assertEqual(out.splitlines(), self.models)
        self.assertEqual(err.splitlines(), self.observations if enabled else [])

    @contextmanager
    def request(self, target, payload=b""):
        with socket.socket(socket.AF_UNIX) as client:
            client.settimeout(5)
            client.connect(str(self.path))
            header = (f"{target} HTTP/1.1\r\nHost: local\r\nConnection: close\r\n"
                      "Authorization: Bearer private-header\r\nContent-Type: application/json\r\n"
                      f"Content-Length: {len(payload)}\r\n\r\n")
            client.sendall(header.encode() + payload)
            with HTTPResponse(client) as response:
                response.begin()
                yield response

    def discovery(self):
        before = len(self.server.requests)
        with self.request("GET /v1/models") as response:
            self.assertEqual(response.status, 200)
            self.assertIn(MODEL.encode(), response.read())
        self.assertEqual(len(self.server.requests), before)

    def exchange(self, target, body, status, kind, parts):
        advance = Event()
        self.server.reply = status, kind, parts, advance
        before = len(self.server.requests)
        with self.request(target, body) as response:
            self.assertEqual(response.status, status)
            self.assertEqual(response.getheader("Content-Type"), kind)
            for part in parts:
                self.assertEqual(response.read(len(part)), part)
                advance.set()
            self.assertEqual(response.read(), b"")
        self.assertEqual(len(self.server.requests), before + 1)
        method, path, sent = self.server.requests[-1]
        self.assertEqual(f"{method} {path}", target)
        return sent

    def post(self, *parts, tokens=None, kind=JSON, status=200):
        data = dict(model=MODEL, messages=[dict(role="user", content="private-prompt 雪")],
                    stream=kind == SSE, max_completion_tokens=33, max_tokens=22, temperature=0.8, seed=6)
        if data["stream"]:
            data.update(stream_options={"include_usage": True},
                        tools=[{"type": "function", "function": {"name": "private-tool"}}])
        sent = self.exchange("POST /v1/chat/completions", encode(data), status, kind, parts)
        del data["max_completion_tokens"]
        data.update(max_tokens=512, temperature=0, seed=42)
        self.assertEqual(json.loads(sent), data)
        self.models.append(b"MODEL " + encode(dict(bytes=len(sent), tools=len(data.get("tools", [])))))
        self.observations.append(b"USAGE " + encode(dict(call=len(self.models), reported_tokens=tokens)))

    def test_fragmented_json_and_terminal_stream_usage_are_observed_without_adapting_bytes(self):
        with self.proxy():
            self.assertEqual(self.exchange("GET /props", b"", 200, JSON, (b'{"usage":{"total_tokens":999}}',)), b"")
            self.post(b' { "choices": [{"message":{"content":"private-reply \xe9',
                      b'\x9b\xaa"}}],\r\n"usage":{"prompt_tokens":35,"completion_tokens":7,"total_to',
                      b'kens":42}}\n', tokens=42)
            self.discovery()
            self.post(b'data: {"choices":[{"delta":{"content":"private-stream \xe9',
                      b'\x9b\xaa"}}],"usage":null}\r\n\r', b'\ndata: {"choices":[],"us',
                      b'age":{"prompt_tokens":20,"completion_tokens":3,"total_tokens":2',
                      b'3}}\r\n\r\ndata: [DO', b'NE]\r\n\r\n', tokens=23, kind=SSE)
            self.post(b'{"usage":{"total_tokens":0}}', tokens=0)

    def test_unconfirmed_totals_and_http_errors_emit_null_once_each(self):
        with self.proxy():
            for payload in (b'{"choices":[]}', b'{"usage":null}', b'{"usage":{"total_tokens":42}',
                            b'{"usage":{"total_tokens":"42"}}', b'{"usage":{"total_tokens":true}}',
                            b'{"usage":{"total_tokens":-1}}', b'{"usage":{"total_tokens":2.5}}',
                            b'{"usage":{"prompt_tokens":30,"completion_tokens":11,"total_tokens":42}}'):
                self.post(payload)
            event = b'data: {"choices":[],"usage":{"total_tokens":42}}\n\n'
            done = b'data: [DONE]\n\n'
            self.post(event, event, done, kind=SSE)
            self.post(event, kind=SSE)
            self.post(b'data: {"choices":[],"usage":null}\n\n', done, kind=SSE)
            self.post(b'{"error":"private-error","usage":{"total_tokens":42}}', status=429)

    def test_invalid_or_excessive_reports_do_not_break_later_turns(self):
        with self.proxy():
            self.post(b'{"usage":{"total_tokens":4294967296}}')
            self.post(b'{"error":"private","usage":{"total_tokens":7}}')
            self.post(b'{"usage":{"total_tokens":7},"text":"\xff"}')
            self.post(b'{"usage":{"total_tokens":7},"text":"' + b'x' * (2 * 1024 * 1024) + b'"}')
            self.post(b'data: {"usage":{"total_tokens":1}}\n\ndata: {"choices":[]}\n\ndata: [DONE]\n\n', kind=SSE)
            self.post(b'data: {"usage":{"total_tokens":1}}\n\ndata: [DONE]\n\ndata: {}\n\n', kind=SSE)
            self.post(b': keep-alive\n\ndata: {"usage":\ndata: {"total_tokens":45}}\n\ndata: [DONE]\n\n',
                      kind=SSE, tokens=45)

    def test_matched_budget_counts_upstream_errors_and_stops_after_six_posts(self):
        with self.proxy(matched=True):
            self.post(b'{"usage":{"total_tokens":42}}', tokens=42)
            self.post(b'{"error":"private-error"}', status=503)
            self.discovery()
            for _ in range(4):
                self.post(b'{"usage":{"total_tokens":7}}', tokens=7)
            self.assertEqual(len(self.server.requests), 6)
            payload = encode(dict(model=MODEL, messages=[dict(role="user", content="private-prompt")]))
            for _ in range(2):
                self.discovery()
                with self.request("POST /v1/chat/completions", payload) as response:
                    self.assertEqual((response.status, response.read()), (429, b"{}"))
                self.assertEqual(len(self.server.requests), 6)

    def test_unset_usage_flag_preserves_existing_benchmark_output(self):
        with self.proxy(enabled=False):
            self.post(b'{"usage":{"total_tokens":42}}', tokens=42)
            self.post(b'data: {"choices":[],"usage":{"total_tokens":5}}\n\ndata: [DONE]\n\n', tokens=5, kind=SSE)

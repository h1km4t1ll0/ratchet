"""Probe the real offline socket with a discovery and a chat request."""

from http.client import HTTPResponse
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest


class RejectionEndpoint(unittest.TestCase):
    def wait_ready(self, proc, path):
        ready = path.with_name(f"llm.{proc.pid}.ready")
        deadline = time.monotonic() + 10
        while not ready.is_file():
            self.assertIsNone(proc.poll())
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.01)
        self.assertTrue(path.is_socket())
        self.assertEqual(ready.read_bytes(), b"")
        self.assertIsNone(proc.poll())

    def test_model_discovery_emits_no_calls_and_cannot_reuse_a_stale_signal(self):
        script = Path(__file__).with_name("model.mjs")
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "llm.sock"
            stale = path.with_name("llm.0.ready")
            stale.write_bytes(b"earlier")
            proc = subprocess.Popen(["node", str(script)], env=dict(os.environ, BENCH_SOCKET=work),
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                self.wait_ready(proc, path)
                with socket.socket(socket.AF_UNIX) as client:
                    client.settimeout(5)
                    client.connect(str(path))
                    client.sendall(b"GET /v1/models HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n")
                    with HTTPResponse(client) as response:
                        response.begin()
                        self.assertEqual(response.status, 200)
                        self.assertIn(b"Qwen3.5-0.8B", response.read())
                self.assertEqual(stale.read_bytes(), b"earlier")
            finally:
                proc.terminate()
                out, err = proc.communicate(timeout=5)
            self.assertEqual((out, err), ("", ""))

    def test_isolated_repeat_never_forwards_and_retains_only_attempt_metadata(self):
        script = Path(__file__).with_name("pair_reject.mjs")
        with tempfile.TemporaryDirectory() as work, socket.socket() as upstream:
            upstream.bind(("127.0.0.1", 0))
            upstream.listen(1)
            upstream.settimeout(0.1)
            environment = dict(os.environ, BENCH_SOCKET=work, BENCH_MODEL_PORT=str(upstream.getsockname()[1]))
            path = Path(work) / "llm.sock"
            proc = subprocess.Popen(["node", str(script)], env=environment,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                self.wait_ready(proc, path)
                for target, body in (("GET /v1/models", ""), ("POST /v1/chat/completions", '{"text":"private"}')):
                    with socket.socket(socket.AF_UNIX) as client:
                        client.settimeout(5)
                        client.connect(str(path))
                        request = (target + " HTTP/1.1\r\nHost: local\r\nAuthorization: private\r\n"
                                   + f"Content-Length: {len(body)}\r\n\r\n{body}")
                        client.sendall(request.encode())
                        with HTTPResponse(client) as response:
                            response.begin()
                            self.assertEqual(response.status, 503)
                            self.assertNotIn(b"private", response.read())
                with self.assertRaises(TimeoutError):
                    upstream.accept()
            finally:
                proc.terminate()
                out, err = proc.communicate(timeout=5)
            self.assertEqual(err, "")
            self.assertEqual(out.splitlines(), ['BLOCKED {"post":false}', 'BLOCKED {"post":true}'])

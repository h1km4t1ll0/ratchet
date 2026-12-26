"""Exercise a streamed chat through /api while the model holds an HTTP chunk."""

import json
import time
import unittest
from http.client import HTTPConnection
from threading import Event
from unittest.mock import patch

from background_tasks import ADMIN, OTHER, SETTINGS, EngineFixture, Peer


ANSWER = "The café is open ✓"
TRANSIENT = "fixture-only progress"


def event(**fields):
    return b"data: " + json.dumps(fields, ensure_ascii=False).encode() + b"\r\n\r\n"


def chunk(body):
    return f"{len(body):x}\r\n".encode() + body + b"\r\n"


class StreamingPeer(Peer):
    def do_POST(self):
        if self.path != "/model":
            return super().do_POST()
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(request)
        if len(self.server.requests) > 1:
            return self.respond({}, 503)
        self.protocol_version = "HTTP/1.1"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        progress = event(choices=[dict(delta=dict(reasoning_content=TRANSIENT))])
        content = event(choices=[dict(delta=dict(content=ANSWER), finish_reason="stop")])
        usage = event(choices=[], usage=dict(total_tokens=37))
        # Pause within one UTF-8 character. The next code point marked below
        # crosses an HTTP chunk boundary inside the same SSE line.
        boundary = content.index("✓".encode()) + 1
        body = chunk(content[:boundary])
        pause = body.index("é".encode()) + 1
        try:
            self.wfile.write(chunk(progress) + body[:pause])
            self.wfile.flush()
            self.server.paused.set()
            if self.server.resume.wait(12):
                tail = chunk(content[boundary:] + usage + b"data: [DONE]\r\n\r\n")
                self.wfile.write(body[pause:] + tail + chunk(b""))
        except (BrokenPipeError, ConnectionResetError):
            pass  # The cancelled turn closed the provider socket.
        finally:
            self.server.finished.set()


class StreamStop(EngineFixture):
    def setUp(self):
        super().setUp()
        settings = patch.dict(SETTINGS, model="Muse-Glimmer-1.5-30B")
        settings.start()
        self.addCleanup(settings.stop)
        self.db.RequestHandlerClass = StreamingPeer
        self.db.paused, self.db.resume, self.db.finished = Event(), Event(), Event()
        self.addCleanup(self.db.resume.set)

    def start_stream(self):
        conn = HTTPConnection("127.0.0.1", 7000, timeout=5)
        self.addCleanup(conn.close)
        request = dict(op="chat", id="notes", input="Is it open?", stream="reasoning", effort="high")
        headers = {"X-Ratchet": "1", "Cookie": "ratchet_session=" + ADMIN}
        conn.request("POST", "/api", json.dumps(request), headers)
        response = conn.getresponse()
        self.addCleanup(response.close)
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers.get_content_type(), "application/x-ndjson")
        self.assertEqual(json.loads(response.readline())["reasoning"], TRANSIENT)
        self.assertTrue(self.db.paused.wait(2))
        self.assertEqual(len(self.db.requests), 1)
        self.assertTrue(self.db.requests[0]["stream"])
        self.assertEqual(self.db.requests[0]["reasoning_effort"], "high")
        return response

    def test_stop_does_not_wait_for_chunk_completion(self):
        response = self.start_stream()
        before = time.monotonic()
        self.assertTrue(self.api("stop"))
        self.assertEqual([json.loads(line) for line in response], [dict(error="Stopped")])
        self.assert_released(before)
        # A mutation needs the same workspace lock as the stalled chat.
        self.api("rename", id="notes", input="Stopped turn")
        self.assertFalse(self.db.finished.is_set())
        self.db.resume.set()
        self.assertTrue(self.db.finished.wait(3))
        rows = self.api("messages", id="notes")
        self.assertEqual([r["role"] for r in rows], ["user", "error"])
        self.assertNotIn(TRANSIENT, str(rows))
        self.assertNotIn(ANSWER, str(rows))
        self.assertEqual(len(self.db.requests), 1)

    def test_slow_fragmented_stream_keeps_bytes_and_posts_once(self):
        response = self.start_stream()
        self.api("stop", OTHER)
        time.sleep(1.25)
        self.assertFalse(self.db.finished.is_set())
        self.assertEqual(len(self.db.requests), 1)
        self.db.resume.set()
        self.assertEqual([json.loads(line) for line in response],
                         [dict(reasoningDone=True), dict(data=ANSWER)])
        self.assertEqual(self.replies(), [ANSWER])
        self.assertNotIn(TRANSIENT, str(self.db.records))
        usage = [json.loads(row) for row in self.db.records["test"]["usage"].splitlines()]
        self.assertEqual([(row["ok"], row["tokens"]) for row in usage], [(True, 37)])
        self.assertEqual(len(self.db.requests), 1)


if __name__ == "__main__":
    unittest.main()

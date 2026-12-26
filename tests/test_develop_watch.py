"""Observe a disposable mission without granting the viewer a control channel."""
import http.client
import json
from pathlib import Path
import tempfile
import threading
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
from progress import Progress
import watch


class Watch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.run = self.folder / "draft-example"
        self.run.mkdir()

    def test_isolated_view_uses_allowlist_and_does_not_read_raw_receipts(self):
        with Progress(self.run, "Inspect code", ["src/main.rt"], "a" * 40, "interface") as view:
            view.update("mission", task=dict(id="mission", runId="a", prompt="sensitive", reviewKey="secret",
                                            completed=1, outline=["A", "B", "C", "D"], callsUsed=1))
            (self.run / "response.json").write_text("private")
            data = watch.latest(self.folder)
            self.assertEqual(data["task"]["completed"], 1)
            self.assertEqual(data["stage"], "mission")
            for word in ("secret", "sensitive", "private"):
                self.assertNotIn(word, json.dumps(data))
            view.update("ready", revision="c" * 40)
        self.assertEqual(watch.latest(self.folder)["stage"], "ready")
        self.assertEqual(watch.latest(self.folder, "draft-different"), None)

    def test_failure_leaves_an_explicit_stop_without_error_contents(self):
        with self.assertRaises(RuntimeError):
            with Progress(self.run, "Check", [], "a" * 40, "full"):
                raise RuntimeError("private path")
        result = watch.latest(self.folder)
        self.assertEqual(result["stage"], "stopped")
        self.assertNotIn("private path", json.dumps(result))

    def test_latest_uses_start_time_and_pinned_run_cannot_switch(self):
        other = self.folder / "draft-new"
        other.mkdir()
        with Progress(self.run, "First", [], "a" * 40, "full") as first:
            with Progress(other, "Second", [], "b" * 40, "full") as second:
                second.update(started=first.data["started"] + 1)
                first.update("verifying")
                self.assertEqual(watch.latest(self.folder)["goal"], "Second")
                self.assertEqual(watch.latest(self.folder, self.run.name)["goal"], "First")

    def test_no_follow_and_no_mixed_or_partial_snapshots(self):
        private = self.folder / "private"
        private.write_text('{"started":99,"branch":"hex/draft-example","secret":true}')
        (self.run / "progress.json").symlink_to(private)
        self.assertIsNone(watch.latest(self.folder))
        other = self.folder / "forbidden"
        other.mkdir()
        (other / "progress.json").write_text(private.read_text())
        (self.folder / "draft-other").symlink_to(other)
        self.assertIsNone(watch.latest(self.folder))

    def test_read_only_server_requires_local_host_and_bearer(self):
        server = watch.viewer(self.folder, 0)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        address, port = server.server_address
        self.assertEqual(address, "127.0.0.1")
        def get(path, key="", method="GET", **headers):
            client = http.client.HTTPConnection(address, port, timeout=3)
            try:
                client.request(method, path, headers={"Authorization": "Bearer " + key, **headers})
                res = client.getresponse()
                return res.status, res.read(), res.headers
            finally:
                client.close()
        key = server.key
        status, page, headers = get("/")
        self.assertEqual(status, 200)
        self.assertNotIn(key.encode(), page)
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertEqual(get("/progress")[0], 403)
        self.assertEqual(get("/progress", key, Host="example.org")[0], 403)
        self.assertEqual(get("/progress", key, Origin="https://example.org")[0], 403)
        self.assertEqual(get("/progress", key, "POST")[0], 501)
        self.assertEqual(get("/../session.py", key)[0], 404)
        status, data, headers = get("/progress", key)
        self.assertEqual((status, json.loads(data)), (200, None))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers["Access-Control-Allow-Origin"])


if __name__ == "__main__":
    unittest.main()

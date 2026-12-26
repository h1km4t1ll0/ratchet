"""Pair the isolated engine with a scripted stdin/stdout host, never a model."""

import io
import json
import subprocess
import unittest
from concurrent.futures import ThreadPoolExecutor
from queue import Queue
from threading import Event
from unittest.mock import patch

from background_tasks import EngineFixture, OTHER, Peer, SETTINGS


KEY = "disposable-fixture-database-key-123456"
LOCAL_TOKEN = "private-local-provider-token"


class SettingsPeer(Peer):
    """Keep the opaque settings payload by tenant, as the database would."""

    def do_POST(self):
        if self.path != "/rpc":
            return super().do_POST()
        body = self.rfile.read(int(self.headers["Content-Length"]))
        request = json.loads(body)
        op, tenant, value = request["op"], request["ns"], request["v"]
        if op == "load-settings" and value == KEY:
            return self.respond(dict(value=self.server.saved[tenant]))
        if op == "save-settings" and json.loads(value)["key"] == KEY:
            self.server.saved[tenant] = json.loads(value)["data"]
            return self.respond(dict(value=""))
        with patch.object(self, "rfile", io.BytesIO(body)):
            super().do_POST()


class CodexBridge(EngineFixture):
    def launch(self):
        self.env["RATCHET_KEY"] = KEY
        self.db.RequestHandlerClass = SettingsPeer
        original = json.dumps(dict(SETTINGS, token=LOCAL_TOKEN))
        self.db.saved = {"test": original, "test:other": original}
        super().launch()

    def tearDown(self):
        super().tearDown()
        self.assertEqual(self.db.requests, [], "A chat reached the local HTTP provider")

    def host(self):
        """Acknowledge pings, then deliver scripted responses only to matching IDs."""
        pending = None
        seen_ping = False
        try:
            for line in self.bridge.stdout:
                frame = json.loads(line)
                reply = dict(ok=True)
                if frame.get("ping") is True:
                    if seen_ping:
                        self.ready.set()
                    seen_ping = True
                    active = frame.get("active", "")
                    if active:
                        self.assertIsNotNone(pending)
                        self.assertEqual(active, pending[0])
                        self.polling.set()
                    elif pending:
                        self.cancelled.set()
                        pending = None
                else:
                    self.assertIsNone(pending)
                    self.assertTrue(frame["id"])
                    self.assertIsInstance(frame["messages"], list)
                    self.requests.append(frame)
                    response, poll = self.script.get_nowait()
                    pending = (frame["id"], response)
                    if poll:
                        self.send(reply)
                        continue
                if pending and pending[1] is not None:
                    reply = dict(pending[1], id=pending[0])
                    pending = None
                self.send(reply)
        except BrokenPipeError:
            if not self.closing.is_set():
                raise
        finally:
            self.ready.set()

    def send(self, data):
        self.bridge.stdin.write(json.dumps(data, ensure_ascii=False) + "\n")
        self.bridge.stdin.flush()

    def disconnect(self):
        self.closing.set()
        self.bridge.kill()
        self.bridge.wait(timeout=5)

    def pair(self):
        self.api("models", provider="codex", reject=True)
        self.ready, self.closing = Event(), Event()
        self.polling, self.cancelled = Event(), Event()
        self.requests, self.script = [], Queue()
        self.bridge = subprocess.Popen(
            ["/engine", "codex-bridge"], cwd=self.root, env=self.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        self.addCleanup(self.bridge.stdin.close)
        self.addCleanup(self.bridge.stdout.close)
        pool = ThreadPoolExecutor(max_workers=1)
        self.addCleanup(pool.shutdown)
        host = pool.submit(self.host)
        self.addCleanup(host.result, timeout=5)
        self.addCleanup(self.disconnect)
        self.assertTrue(self.ready.wait(8), "Timed out waiting for the bridge handshake")
        self.assertFalse(host.done(), "The bridge exited during pairing")
        self.assertEqual(self.api("models", provider="codex"), ["Codex"])
        self.assertEqual(self.api("state")["config"]["provider"], "local")
        self.api("connection", provider="codex", model="", token="")
        config = self.api("state")["config"]
        self.assertEqual((config["provider"], config["model"]), ("codex", "Codex"))
        self.assertEqual(config["toolProtocol"], "json")
        self.assertIs(config["key"], False)
        self.assertIs(config["canPropose"], False)

    def test_chat_uses_json_tools_and_only_the_paired_tenant(self):
        self.pair()
        self.api("models", OTHER, provider="codex", reject=True)
        self.assertEqual(self.api("state", OTHER)["config"]["provider"], "local")
        text = "Café inventory ✓"
        (self.root / "workspace" / "guide.txt").write_text(text, encoding="utf-8")
        prompt = "Read guide.txt and quote the inventory label."
        read = json.dumps(dict(tool="read", path="guide.txt"))
        self.script.put((dict(ok=True, answer=read, tokens=11), False))
        self.script.put((dict(ok=True, answer=text, tokens=17), True))
        self.assertEqual(self.api("chat", id="notes", input=prompt, timeout=10), text)
        self.assertEqual(self.replies(), [text])
        first, second = self.requests
        self.assertNotEqual(first["id"], second["id"])
        self.assertIn(prompt, str(first["messages"]))
        self.assertIn(text, str(second["messages"]))
        self.assertTrue(self.polling.is_set())
        self.assertNotIn(LOCAL_TOKEN, str(self.requests))
        self.assertNotIn(KEY, str(self.requests))
        usage = self.db.records["test"]["usage"].splitlines()
        self.assertEqual([(row["provider"], row["tokens"]) for row in map(json.loads, usage)],
                         [("codex", 11), ("codex", 17)])
        self.api("connection", provider="local", model="fixture", token="")
        self.assertEqual(self.api("state")["config"]["provider"], "local")

    def test_stop_retires_the_polled_request_without_a_reply(self):
        self.pair()
        self.script.put((None, True))
        with ThreadPoolExecutor(max_workers=1) as pool:
            chat = pool.submit(self.api, "chat", id="notes", input="Keep waiting.", reject=True, timeout=12)
            self.assertTrue(self.polling.wait(6), "Bridge did not poll the pending request")
            self.assertIsNone(self.api("request"), "Codex exposed a manual relay request")
            self.api("stop")
            self.assertIn("Stopped", chat.result(timeout=4))
        self.assertTrue(self.cancelled.wait(5), "The bridge kept polling a stopped ID")
        self.assertEqual(self.replies(), [])
        self.assertEqual(len(self.requests), 1)

    def test_host_error_and_disconnect_never_fall_back_to_another_provider(self):
        self.pair()
        self.script.put((dict(ok=False), True))
        self.api("chat", id="notes", input="Report availability.", reject=True, timeout=10)
        self.assertEqual(len(self.requests), 1)
        self.disconnect()
        self.api("chat", id="notes", input="Try again.", reject=True, timeout=10)
        self.assertEqual(self.replies(), [])
        self.assertEqual(self.api("state")["config"]["provider"], "codex")
        subprocess.run(["/engine", "codex-restore"], cwd=self.root, env=self.env, check=True, timeout=6)
        restored = self.api("state")["config"]
        self.assertEqual((restored["provider"], restored["model"]), ("local", "fixture"))
        self.assertIs(restored["key"], True)
        self.assertEqual(json.loads(self.db.saved["test"])["token"], LOCAL_TOKEN)


if __name__ == "__main__":
    unittest.main()

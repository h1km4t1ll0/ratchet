"""Pair the isolated engine with a scripted stdin/stdout host, never a model."""

import io
import json
import subprocess
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from queue import Queue
from threading import Event
from unittest.mock import patch

from background_tasks import EngineFixture, OTHER, Peer, SETTINGS


KEY = "disposable-fixture-database-key-123456"
LOCAL_TOKEN = "private-local-provider-token"
PLAN = "1. Plan\n2. Review code [after 1]\n3. Review docs [after 1]\n4. Check\n\nInventory is ready."
MISSION = dict(id="notes", prompt="Compare code and docs.", phases=4, callLimit=4, parallelism=2)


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
        pending = {}
        pair = None
        try:
            for line in self.bridge.stdout:
                frame = json.loads(line)
                if pair is None:
                    self.assertTrue(frame["ping"])
                    self.assertEqual(frame["slots"], 2)
                    pair = frame["pair"]
                    self.send(dict(ok=True, slots=2, pair=pair) if self.dual else dict(ok=True))
                    continue
                route = {}
                slot = frame.get("slot", 0)
                if self.dual:
                    self.assertEqual(frame["pair"], pair)
                    self.assertIn(frame["slot"], (0, 1))
                    route = dict(pair=pair, slot=slot)
                else:
                    self.assertNotIn("slot", frame)
                reply = dict(ok=True, **route)
                if frame.get("ping") is True:
                    self.ready.set()
                    active = frame.get("active", "")
                    if active:
                        self.assertEqual(active, pending[slot][0]["id"])
                        self.polling[slot].set()
                    elif slot in pending:
                        self.cancelled[slot].set()
                        del pending[slot]
                else:
                    self.assertNotIn(slot, pending)
                    self.assertTrue(frame["id"])
                    self.assertIsInstance(frame["messages"], list)
                    self.requests.append(frame)
                    response, poll = self.script.get_nowait()
                    pending[slot] = (frame, response)
                    if poll:
                        self.send(reply)
                        continue
                if slot in pending:
                    original, response = pending[slot]
                    if callable(response):
                        response = response(original)
                    if response is not None:
                        reply = {**route, "id": original["id"], **response}
                        del pending[slot]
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

    def start_bridge(self, dual, *, owner=None, answers=()):
        # A new host process may pair without changing the tenant settings.
        # An automatic restart can dispatch before its first heartbeat.
        test = self if owner is None else owner
        self.api("models", provider="codex", reject=True)
        self.dual = dual
        self.ready, self.closing = Event(), Event()
        self.polling, self.cancelled = [Event(), Event()], [Event(), Event()]
        self.requests, self.script = [], Queue()
        for answer in answers:
            self.script.put((dict(ok=True, answer=answer, tokens=17), False))
        self.bridge = subprocess.Popen(
            ["/engine", "codex-bridge"], cwd=test.root, env=test.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        test.addCleanup(self.bridge.stdin.close)
        test.addCleanup(self.bridge.stdout.close)
        pool = ThreadPoolExecutor(max_workers=1)
        test.addCleanup(pool.shutdown)
        host = pool.submit(self.host)
        test.addCleanup(host.result, timeout=5)
        test.addCleanup(self.disconnect)
        self.assertTrue(self.ready.wait(8), "Timed out waiting for the bridge handshake")
        self.assertFalse(host.done(), "The bridge exited during pairing")
        self.assertEqual(self.api("models", provider="codex"), ["Codex"])
        status = json.loads((test.root / ".ratchet" / "default-codexStatus").read_text())
        self.assertEqual(status["slots"], 2 if dual else 1)
        self.pair_id = status["pair"]

    def pair(self, dual=False):
        self.start_bridge(dual)
        self.assertEqual(self.requests, [])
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
        self.assertTrue(self.polling[0].is_set())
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
            self.assertTrue(self.polling[0].wait(6), "Bridge did not poll the pending request")
            self.assertIsNone(self.api("request"), "Codex exposed a manual relay request")
            self.api("stop")
            self.assertIn("Stopped", chat.result(timeout=4))
        self.assertTrue(self.cancelled[0].wait(5), "The bridge kept polling a stopped ID")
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

    def test_legacy_pairing_keeps_independent_phases_sequential(self):
        self.pair()
        reports = [PLAN, "Code checked.", "Manual checked.", "All clear."]
        for answer in reports:
            self.script.put((dict(ok=True, answer=answer), True))
        self.api("taskStart", **MISSION)
        done = self.wait_for("completed", timeout=12)
        self.assertEqual((done["completed"], done["callsUsed"]), (4, 4))
        self.assertEqual(self.replies(), reports)
        self.assertEqual(len(self.requests), 4)

    def pause_write(self, target, matches):
        """Hold an acknowledgement after the database has applied the write."""
        entered, release = Event(), Event()
        self.addCleanup(release.set)

        class HeldWrite(dict):
            def __setitem__(records, key, value):
                super().__setitem__(key, value)
                if key == target and not entered.is_set() and matches(json.loads(value.splitlines()[-1])):
                    entered.set()
                    if not release.wait(12):
                        self.db.unexpected.append("write acknowledgement timed out")

        self.db.records["test"] = HeldWrite(self.db.records["test"])
        return entered, release

    def wait_until(self, matches):
        deadline = time.monotonic() + 8
        while True:
            task = self.api("taskStatus")
            if matches(task):
                return task
            self.assertLess(time.monotonic(), deadline, task)
            time.sleep(0.05)

    def assert_replacement_blocked(self, replacement):
        task = self.wait_until(lambda row: row["status"] != "running")
        self.assertEqual(replacement.requests, [])
        self.assertEqual(task["status"], "failed")
        return task

    def test_only_explicit_resume_can_move_a_read_to_another_host(self):
        self.pair(dual=True)
        text = "Private findings from guide.txt"
        (self.root / "workspace" / "guide.txt").write_text(text)
        first = "Inventory complete."
        read = json.dumps(dict(tool="read", path="guide.txt"))
        for answer in (first, read):
            self.script.put((dict(ok=True, answer=answer, tokens=17), False))
        observed, release = self.pause_write(
            "sessions/notes", lambda row: row["role"] == "observation" and row["content"] == text)
        run = self.api("taskStart", id="notes", prompt="Inspect guide.txt.", phases=2, callLimit=3)["runId"]
        second = CodexBridge()
        try:
            self.assertTrue(observed.wait(8), "missing file observation")
            self.assertEqual(len(self.requests), 2)
            self.assertNotIn(self.pair_id, str(self.db.records))
            self.disconnect()
            second.start_bridge(False, owner=self, answers=["Reviewed the inventory."])
            self.assertNotEqual(second.pair_id, self.pair_id)
        finally:
            release.set()
        failed = self.assert_replacement_blocked(second)
        self.assertEqual((failed["completed"], failed["callsUsed"], failed["reportedTokens"]), (1, 2, 34))
        self.assertEqual(self.replies(), [first])

        self.api("taskResume", runId=run, completed=1)
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["callsUsed"], done["reportedTokens"]), (run, 3, 51))
        self.assertEqual(len(second.requests), 1)
        self.assertIn(first, str(second.requests[0]["messages"]))
        self.assertNotIn(text, str(second.requests))
        self.assertEqual(self.replies(), [first, "Reviewed the inventory."])
        for pair in (self.pair_id, second.pair_id):
            self.assertNotIn(pair, str(self.db.records))
            self.assertNotIn(pair, str(self.db.saved))

    def test_boot_can_wait_for_a_new_pairing_but_cannot_switch_again(self):
        self.pair()
        first = "Inventory complete."
        self.script.put((dict(ok=True, answer=first, tokens=17), False))
        saved, release = self.pause_write("task", lambda row: row["completed"] == 1)
        request = dict(id="notes", prompt="Compare the notes.", phases=3, callLimit=3, autoResume=1)
        run = self.api("taskStart", **request)["runId"]
        try:
            self.assertTrue(saved.wait(8), "missing first checkpoint")
            self.process.kill()
            self.process.wait(timeout=5)
            self.disconnect()
        finally:
            release.set()
        # Keep the saved provider and DB intact across the engine restart.
        saved, release = self.pause_write("task", lambda row: row["completed"] == 2)
        super().launch("me")
        waiting = self.wait_until(lambda row: row.get("waitingForCodex") == 1)
        self.assertEqual((waiting["status"], waiting["callsUsed"]), ("running", 1))
        second, third = CodexBridge(), CodexBridge()
        try:
            second.start_bridge(True, owner=self, answers=["Checked the notes."])
            self.assertTrue(saved.wait(8), "missing second checkpoint")
            self.assertEqual(len(second.requests), 1)
            self.assertIn(first, str(second.requests[0]["messages"]))
            self.assertNotIn(second.pair_id, str(self.db.records))
            second.disconnect()
            third.start_bridge(True, owner=self, answers=["Unexpected transfer."])
            self.assertEqual(len({self.pair_id, second.pair_id, third.pair_id}), 3)
        finally:
            release.set()
        failed = self.assert_replacement_blocked(third)
        self.assertEqual((failed["runId"], failed["completed"], failed["callsUsed"]), (run, 2, 2))
        self.assertEqual(self.replies(), [first, "Checked the notes."])
        for pair in (self.pair_id, second.pair_id, third.pair_id):
            self.assertNotIn(pair, str(self.db.records))
            self.assertNotIn(pair, str(self.db.saved))

    def start_parallel(self):
        self.pair(dual=True)
        self.script.put((dict(ok=True, answer=PLAN, tokens=7), False))
        self.release = {2: Event(), 3: Event()}
        self.responded = {2: Event(), 3: Event()}

        def middle(frame):
            prompt = frame["messages"][-1]["content"]
            phase = 2 if "phase 2 of 4" in prompt else 3
            self.assertIn(f"phase {phase} of 4", prompt)
            self.assertIn("Inventory is ready.", prompt)
            self.assertNotIn("Review docs" if phase == 2 else "Review code", prompt)
            if self.release[phase].is_set():
                self.responded[phase].set()
                return dict(ok=True, answer=f"Checked phase {phase}.", tokens=phase * 11)

        self.script.put((middle, True))
        self.script.put((middle, True))
        self.script.put((dict(ok=True, answer="All checked.", tokens=19), True))
        run = self.api("taskStart", **MISSION)["runId"]
        for polling in self.polling:
            self.assertTrue(polling.wait(8), "Both phases must start before either can finish")
        self.assertEqual(len(self.requests), 3)
        self.assertEqual({r["slot"] for r in self.requests[1:]}, {0, 1})
        self.assertEqual(len({r["id"] for r in self.requests}), 3)
        self.assertEqual(self.replies(), [PLAN])
        return run

    def test_parallel_turns_return_to_their_own_phases_in_reverse_order(self):
        self.start_parallel()
        self.release[3].set()
        self.assertTrue(self.responded[3].wait(4))
        self.assertFalse(self.responded[2].is_set())
        self.release[2].set()
        done = self.wait_for("completed", timeout=12)
        self.assertEqual((done["callsUsed"], done["meteredCalls"], done["reportedTokens"]), (4, 4, 81))
        self.assertEqual(self.replies(), [PLAN, "Checked phase 2.", "Checked phase 3.", "All checked."])
        self.assertEqual(len(self.requests), 4)
        self.assertEqual(len({r["id"] for r in self.requests}), 4)
        self.assertNotIn(LOCAL_TOKEN, str(self.requests))

    def test_stop_retires_both_pending_ids_without_replay(self):
        run = self.start_parallel()
        self.api("taskStop", runId=run)
        stopped = self.wait_for("stopped", timeout=5)
        for cancelled in self.cancelled:
            self.assertTrue(cancelled.wait(5))
        self.assertEqual((stopped["completed"], stopped["callsUsed"]), (1, 3))
        self.assertEqual(self.replies(), [PLAN])
        self.assertEqual(len(self.requests), 3)

    def test_wrong_pair_never_supplies_a_result(self):
        # A previous pairing lost its process before removing its request.
        old = self.root / ".ratchet" / "default-codexRequest2"
        old.write_text(json.dumps(dict(id="prior", pair="retired", expires=9999999999999,
                                       messages=[dict(role="user", content="Never replay this.")])))
        self.pair(dual=True)
        self.script.put((dict(ok=True, pair="retired", answer="Wrong pairing."), True))
        self.api("chat", id="notes", input="Check the notes.", reject=True, timeout=10)
        self.assertEqual(self.replies(), [])
        self.assertEqual(len(self.requests), 1)
        self.assertNotIn("Never replay", str(self.requests))


if __name__ == "__main__":
    unittest.main()

"""Exercise the development CLI with a disposable database and scripted Codex host."""

import json
import subprocess
import unittest
from concurrent.futures import ThreadPoolExecutor
from queue import Queue
from threading import Event

import codex_bridge
from background_tasks import EngineFixture, SETTINGS


PROMPT = "Review example.rt and propose a correction.\nKeep the café label."
PLAN = "1. Plan\n2. Read code [after 1]\n3. Check limits [after 1]\n4. Verify\n\nThe example is available."
CODE = "The code returns an off-by-one count."
LIMITS = "The specification requires exactly seven entries."
SOURCE = "fn count() -> usize { 6 }\n"
EDIT = dict(path="src/example.rt", old="{ 6 }", input="{ 7 }")
DRAFT = json.dumps(dict(title="Draft only", summary="Adjust the total.", edits=[EDIT]))
FIXED = json.dumps(dict(title="Fix the café count", summary="Return seven entries.", edits=[EDIT]),
                   ensure_ascii=False)
REVISE = "REVISE\nState the verified count explicitly."
PASS = "PASS\nThe code now matches the evidence."


class DevelopMission(EngineFixture):
    def launch(self):
        # EngineFixture supplies the HTTP peer. Only the CLI owns the task.
        self.env["RATCHET_KEY"] = codex_bridge.KEY
        self.db.settings = dict(SETTINGS, codex="on", tools="list,read,search", steps="4",
                                token=codex_bridge.LOCAL_TOKEN)
        self.rows = self.db.records["test"]
        source = self.root / "workspace/src/example.rt"
        source.parent.mkdir(parents=True)
        source.write_text(SOURCE)
        self.source = source

    def tearDown(self):
        super().tearDown()
        self.assertEqual(self.db.requests, [], "The development CLI contacted another provider")
        self.assertEqual(self.source.read_text(), SOURCE)

    def pair(self):
        host = self.host = codex_bridge.CodexBridge()
        host.dual = True
        host.ready, host.closing = Event(), Event()
        host.polling, host.cancelled = [Event(), Event()], [Event(), Event()]
        host.requests, host.script = [], Queue()
        host.bridge = subprocess.Popen(
            ["/engine", "codex-bridge"], cwd=self.root, env=self.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        self.addCleanup(host.bridge.stdin.close)
        self.addCleanup(host.bridge.stdout.close)
        pool = ThreadPoolExecutor(max_workers=1)
        self.addCleanup(pool.shutdown)
        running = pool.submit(host.host)
        self.addCleanup(running.result, timeout=5)
        self.addCleanup(host.disconnect)
        self.assertTrue(host.ready.wait(8), "missing bridge handshake")
        self.assertFalse(running.done())

    def invoke(self, *, reject=False):
        result = subprocess.run(
            ["/engine", "develop-mission"], cwd=self.root, env=self.env,
            input=json.dumps(dict(prompt=PROMPT), ensure_ascii=False) + "\n",
            capture_output=True, encoding="utf-8", timeout=20)
        if reject:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertEqual(set(receipt), {"task", "reports"})
        return receipt

    def test_missing_bridge_cannot_start_a_task(self):
        self.invoke(reject=True)
        self.assertEqual(self.rows, {})

    def test_new_pairing_cannot_take_over_after_a_read_in_the_same_phase(self):
        observed, release = Event(), Event()

        class PauseObservation(dict):
            def __setitem__(records, key, value):
                super().__setitem__(key, value)
                if key != "sessions/mission" or observed.is_set():
                    return
                row = json.loads(value.splitlines()[-1])
                if row["role"] == "observation" and row["content"] == SOURCE:
                    observed.set()  # The peer saved the read but has not acknowledged it.
                    if not release.wait(12):
                        self.db.unexpected.append("observation acknowledgement timed out")

        self.rows = self.db.records["test"] = PauseObservation(self.rows)
        self.pair()
        original = self.host
        read = json.dumps(dict(tool="read", path="src/example.rt"))
        original.script.put((dict(ok=True, answer=read, tokens=17), False))
        with ThreadPoolExecutor(max_workers=1) as pool:
            mission = pool.submit(self.invoke, reject=True)
            try:
                self.assertTrue(observed.wait(8), "missing first read")
                self.assertEqual(len(original.requests), 1)
                self.assertEqual(json.loads(self.rows["task"])["callsUsed"], 1)
                original.disconnect()
                self.pair()
                # Let an incorrect dispatch fail promptly without a provider timeout.
                self.host.script.put((dict(ok=False), False))
                status = json.loads((self.root / ".ratchet/default-codexStatus").read_text())
                self.assertNotEqual(status["pair"], original.requests[0]["pair"])
            finally:
                release.set()
            mission.result(timeout=10)
        self.assertEqual(self.host.requests, [])
        task = json.loads(self.rows["task"])
        self.assertEqual((task["callsUsed"], task["meteredCalls"], task["reportedTokens"]), (1, 1, 17))
        self.assertEqual(task["completed"], 0)

    def test_only_the_scoped_configuration_can_start(self):
        self.pair()
        original = self.db.settings
        for change in (dict(codex="off"), dict(tools="list,read,search,write"),
                       dict(tools="list,read"), dict(steps="5"), dict(steps="3")):
            with self.subTest(change=change):
                self.db.settings = dict(original, **change)
                self.invoke(reject=True)
                self.assertEqual(self.host.requests, [])
                self.assertEqual(self.rows, {})

    def test_existing_mission_chat_is_never_reused(self):
        self.pair()
        row = json.dumps(dict(role="assistant", content="Earlier report.", time=10)) + "\n"
        for key, value in (("titles/mission", "Already in use"), ("sessions/mission", row)):
            with self.subTest(key=key):
                self.rows[key] = value
                self.invoke(reject=True)
                self.assertEqual(self.host.requests, [])
                self.assertEqual(self.rows, {key: value})
                del self.rows[key]

    def script(self, verdict):
        self.pair()
        host = self.host

        def middle(frame):
            user = frame["messages"][-1]["content"]
            phase = 2 if "phase 2 of 4" in user else 3
            self.assertIn(f"phase {phase} of 4", user)
            self.assertIn("The example is available.", user)
            # Hold both slots open, then finish the sibling first. Only the
            # actual durable staging write can release the primary response.
            if not all(event.is_set() for event in host.polling):
                return None
            if phase == 2 and json.loads(self.rows["task"]).get("staged") != 3:
                return None
            return dict(ok=True, answer=CODE if phase == 2 else LIMITS, tokens=17)

        read = json.dumps(dict(tool="read", path="src/example.rt"))
        for answer in (read, PLAN, middle, middle, DRAFT, REVISE, FIXED, verdict):
            if callable(answer):
                host.script.put((answer, True))
            else:
                host.script.put((dict(ok=True, answer=answer, tokens=17), False))

    def assert_reviewed(self):
        requests = self.host.requests
        self.assertEqual(len(requests), 8)
        self.assertEqual(len({frame["id"] for frame in requests}), 8)
        self.assertEqual({frame["slot"] for frame in requests[2:4]}, {0, 1})
        self.assertIn(SOURCE, requests[1]["messages"][-1]["content"])
        self.assertNotIn(codex_bridge.LOCAL_TOKEN, str(requests))
        self.assertNotIn(codex_bridge.KEY, str(requests))
        for frame in requests[4:]:
            system, user = frame["messages"]
            self.assertEqual((system["role"], user["role"]), ("system", "user"))
            for finding in (CODE, LIMITS):
                self.assertIn(finding, user["content"])
        for index, draft in ((5, DRAFT), (7, FIXED)):
            review, input_data = requests[index]["messages"]
            self.assertIn("independent reviewer", review["content"])
            self.assertIn(json.dumps(draft, ensure_ascii=False), input_data["content"])
        correction, feedback = requests[6]["messages"]
        self.assertIn("correct the draft", correction["content"])
        self.assertIn(REVISE.split("\n")[1], feedback["content"])
        self.assertNotIn("Draft only", str(requests[7]))
        rows = [json.loads(line) for line in self.rows["sessions/mission"].splitlines()]
        return [row["content"] for row in rows if row["role"] == "assistant"]

    def test_approved_repair_returns_ordered_raw_reports_and_public_task(self):
        self.script(PASS)
        receipt = self.invoke()
        self.assertEqual(self.assert_reviewed(), [PLAN, CODE, LIMITS, FIXED])
        self.assertEqual(receipt["reports"], [PLAN, CODE, LIMITS, FIXED])
        task = receipt["task"]
        for key, value in dict(id="mission", prompt=PROMPT, phases=4, completed=4, parallelism=2,
                               status="completed", reviewState="approved", repairs=1, callLimit=16,
                               callsUsed=8, meteredCalls=8, reportedTokens=136).items():
            self.assertEqual(task[key], value, key)
        for private in ("evidence", "reviewDraft", "attempt", "revision", "checkpoint", "active", "held"):
            self.assertNotIn(private, task)
        self.assertNotIn("Draft only", str(receipt))
        self.assertEqual(task["runId"], json.loads(self.rows["task"])["runId"])

        # A completed task alone must block the next invocation, even if its
        # chat has already disappeared. No model request may be dispatched.
        for key in ("titles/mission", "sessions/mission"):
            del self.rows[key]
        before = self.rows.copy()
        self.invoke(reject=True)
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.host.requests), 8)

    def test_second_rejection_publishes_neither_draft_nor_receipt(self):
        self.script("REVISE\nEvidence is still insufficient.")
        self.invoke(reject=True)
        self.assertEqual(self.assert_reviewed(), [PLAN, CODE, LIMITS])
        task = json.loads(self.rows["task"])
        self.assertEqual((task["status"], task["reviewState"], task["completed"]), ("failed", "rejected", 3))
        self.assertEqual((task["callsUsed"], task["repairs"]), (8, 1))
        self.assertNotIn("Draft only", self.rows["sessions/mission"])
        self.assertNotIn("Fix the café count", self.rows["sessions/mission"])


if __name__ == "__main__":
    unittest.main()

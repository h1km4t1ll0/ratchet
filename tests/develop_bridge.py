"""Exercise the compiled development bridge using two scripted stdio hosts."""

import fcntl
import json
import subprocess
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from queue import Empty, Queue
from threading import Event

import codex_bridge
from background_tasks import OPERATOR, OTHER, VIEWER, EngineFixture, SETTINGS


BASE = "a" * 40
TOKEN = "b" * 32
FILES = ["src/example.rt", "src/tasks/budget.rt"]
GOAL = "Fix the café label.\nKeep the review independent."
INFO = dict(op="developInfo", id="notes")
START = dict(op="developStart", id="notes", base=BASE, token=TOKEN, files=FILES,
             input=GOAL, confirmed=True)
STATUS = dict(op="developStatus", id="notes", run=TOKEN)
STOP = dict(op="developStop", id="notes", run=TOKEN)
RECHECK = dict(op="developRecheck", id="notes", run=TOKEN, confirmed=True)
CATALOG = dict(base=BASE, token=TOKEN, files=FILES, busy=False, current=None)
MISSION = dict(run=TOKEN, base=BASE, files=FILES, goal=GOAL, stage="starting")


def different(value):
    return ("1" if value[0] == "0" else "0") + value[1:]


class DevelopBridge(EngineFixture):
    def launch(self):
        self.env["RATCHET_KEY"] = codex_bridge.KEY
        self.db.RequestHandlerClass = codex_bridge.SettingsPeer
        saved = json.dumps(dict(SETTINGS, token=codex_bridge.LOCAL_TOKEN))
        self.db.saved = {"test": saved, "test:other": saved}
        super().launch()
        self.codex = codex_bridge.CodexBridge()
        self.frames, self.unexpected = [], []
        self.script, self.pulses = Queue(), Queue()
        self.mailbox = self.root / ".ratchet/default-developRequest"

    def tearDown(self):
        super().tearDown()
        self.assertEqual(self.db.requests, [], "Development reached an HTTP model")
        self.assertEqual(self.unexpected, [], "Unapproved or replayed request reached the host")
        if hasattr(self.codex, "requests"):
            self.assertEqual(self.codex.requests, [], "Development started a chat turn")

    def pair(self):
        self.codex.start_bridge(dual=True, owner=self)
        self.pair_id = self.codex.pair_id
        self.assertRegex(self.pair_id, r"^[0-9a-f]{32}$")

    def serve(self):
        """Only answer calls explicitly queued by this test. Never invoke a model."""
        try:
            for line in self.development.stdout:
                frame = json.loads(line)
                self.assertEqual(frame["pair"], self.pair_id)
                self.assertEqual(frame["tenant"], "default")
                if "ping" in frame:
                    self.assertEqual(set(frame), {"pair", "tenant", "ping"})
                    self.assertIs(frame["ping"], True)
                    reply = dict(pair=self.pair_id, ok=True)
                else:
                    self.assertEqual(set(frame), {"pair", "tenant", "seq", "expires", "request"})
                    self.assertRegex(frame["seq"], r"^[0-9a-f]{32}$")
                    self.assertIs(type(frame["expires"]), int)
                    self.assertGreater(frame["expires"], time.time_ns() // 1_000_000)
                    self.assertNotIn(codex_bridge.LOCAL_TOKEN, line)
                    self.assertNotIn(codex_bridge.KEY, line)
                    self.frames.append(frame)
                    try:
                        expected, response = self.script.get_nowait()
                    except Empty:
                        expected, response = None, None
                    if frame["request"] != expected:
                        self.unexpected.append(frame)
                        response = dict(error="Unexpected development request.")
                    if callable(response):
                        response = response(frame)
                    reply = dict(pair=self.pair_id, seq=frame["seq"])
                    reply.update(response)
                self.development.stdin.write(json.dumps(reply, ensure_ascii=False) + "\n")
                self.development.stdin.flush()
                if "ping" in frame:
                    self.pulses.put(time.monotonic())
        except BrokenPipeError:
            # A lost pairing can retire the bridge while the old host is replying.
            pass

    def heartbeat(self):
        after = time.monotonic()
        while self.pulses.get(timeout=5) < after:
            pass

    def connect(self):
        self.pair()
        bridge = self.development = subprocess.Popen(
            ["/engine", "develop-bridge", self.pair_id], env=self.env, cwd=self.root,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        self.addCleanup(bridge.stdin.close)
        self.addCleanup(bridge.stdout.close)
        pool = ThreadPoolExecutor(max_workers=1)
        self.addCleanup(pool.shutdown)
        reader = pool.submit(self.serve)
        self.addCleanup(reader.result, timeout=5)
        self.addCleanup(bridge.wait, timeout=5)
        self.addCleanup(bridge.kill)
        # A second ping means Rattle has read the first acknowledgement.
        self.heartbeat()
        self.heartbeat()
        self.assertFalse(reader.done())

    def exchange(self, request, response, *, reject=False):
        before = len(self.frames)
        self.script.put((request, response))
        result = self.api(**request, timeout=12, reject=reject)
        self.assertEqual(len(self.frames), before + 1)
        self.assertEqual(self.frames[-1]["request"], request)
        self.assertNotIn(self.frames[-1]["seq"], [f["seq"] for f in self.frames[:-1]])
        if not reject:
            self.assertEqual(result, response["data"])
        return result

    def test_pairing_requires_the_live_codex_host_in_this_tenant(self):
        self.api(**INFO, reject=True)
        self.pair()
        self.api(**INFO, reject=True)
        for pair, tenant in [(different(self.pair_id), "default"), (self.pair_id, "other"),
                             ("A" * 32, "default")]:
            with self.subTest(tenant=tenant):
                result = subprocess.run(
                    ["/engine", "develop-bridge", pair], cwd=self.root,
                    env=dict(self.env, RATCHET_TENANT=tenant), input="", capture_output=True,
                    encoding="utf-8", timeout=9)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "", "Sent a frame before pairing")

    def test_admin_can_inspect_and_stop_after_switching_away_from_codex(self):
        self.connect()
        self.assertEqual(self.api("state")["config"]["provider"], "local")
        self.exchange(INFO, dict(data=CATALOG))
        self.api(**START, reject=True)
        self.api("connection", provider="codex", model="", token="")
        self.exchange(START, dict(data=MISSION))
        # Approval belongs to the host. A retry gets a new sequence, and cannot
        # reuse the previous successful reply when the host refuses the token.
        reason = "This confirmation has already been used."
        self.assertEqual(self.exchange(START, dict(error=reason), reject=True), reason)
        self.api("connection", provider="local", model="fixture", token="")
        live = dict(MISSION, stage="mission", task=dict(completed=1, callLimit=16, callsUsed=1,
                    workerCalls=[1, 0, 0, 0, 0], meteredCalls=1, reportedTokens=12))
        self.exchange(STATUS, dict(data=live))
        self.exchange(STOP, dict(data=dict(MISSION, stage="stopping")))
        self.exchange(STATUS, dict(data=dict(MISSION, stage="stopped")))
        self.assertNotIn(self.pair_id, str(self.db.records))
        self.assertNotIn(TOKEN, str(self.db.records))

    def test_one_mission_can_use_codex_without_changing_the_workspace_model(self):
        explicit = dict(START, provider="codex")
        focused = dict(explicit, focused=True, files=FILES[:1])
        self.api(**explicit, reject=True)
        self.connect()
        before = self.api("state")["config"]
        self.assertEqual(before["provider"], "local")
        settings = self.db.saved.copy()
        for ticket in (VIEWER, OPERATOR, OTHER, ""):
            self.api(**explicit, ticket=ticket, reject=True)
        for bad in (START, dict(explicit, confirmed=False), dict(explicit, focused=True),
                    dict(explicit, token=""), dict(explicit, key="unexpected"), dict(focused, path=FILES[1]),
                    dict(RECHECK, provider="codex"), dict(INFO, provider="codex"),
                    *(dict(explicit, provider=value) for value in ("local", "Codex", "", None, True, 1))):
            self.api(**bad, reject=True)
        self.assertEqual(self.frames, [])
        self.exchange(explicit, dict(data=MISSION))
        self.exchange(focused, dict(data=dict(MISSION, files=FILES[:1], focused=True)))
        self.assertEqual(self.db.saved, settings)
        self.assertEqual(self.api("state")["config"], before)
        self.api("connection", provider="codex", model="", token="")
        self.api(**dict(explicit, provider="local"), reject=True)
        self.assertEqual(len(self.frames), 2)

    def test_focused_start_must_be_explicit_and_limited_to_one_file(self):
        self.connect()
        start = dict(START, focused=True, files=FILES[:1])
        self.api(**start, reject=True)
        self.api("connection", provider="codex", model="", token="")
        for ticket in (VIEWER, OPERATOR, OTHER, ""):
            self.api(**start, ticket=ticket, reject=True)
        for bad in (dict(START, focused=True), dict(start, confirmed=False), dict(start, path=FILES[1]),
                    dict(start, files=[]), *(dict(start, focused=v) for v in (False, 1, None, "true"))):
            self.api(**bad, reject=True)
        self.assertEqual(self.frames, [])
        self.exchange(start, dict(data=dict(MISSION, files=FILES[:1], focused=True)))

    def test_permissions_are_checked_before_the_host_receives_any_request(self):
        self.connect()
        self.api("connection", provider="codex", model="", token="")
        for ticket in (VIEWER, OPERATOR, OTHER, ""):
            for request in (INFO, START, STATUS, STOP, RECHECK):
                with self.subTest(op=request["op"], ticket=ticket[:1]):
                    self.api(**request, ticket=ticket, reject=True)
        self.assertEqual(self.frames, [])
        self.exchange(INFO, dict(data=CATALOG))

    def test_only_a_confirmed_retry_for_the_pinned_run_reaches_the_host(self):
        self.connect()
        missing = RECHECK.copy()
        del missing["confirmed"]
        invalid = [missing, dict(RECHECK, run=TOKEN[:-1]), dict(RECHECK, run="B" * 32),
                   dict(RECHECK, id="../notes"), dict(RECHECK, files=FILES),
                   dict(RECHECK, input=GOAL), dict(RECHECK, tenant="other"),
                   dict(RECHECK, draft="draft-example"), dict(RECHECK, command="skip")]
        invalid.extend(dict(RECHECK, confirmed=value) for value in (False, 1, "true", None))
        for request in invalid:
            with self.subTest(field=tuple(request)):
                self.api(**request, reject=True)
        self.assertEqual(self.frames, [])
        # A recheck has no inference step. Provider selection can change.
        fresh = different(TOKEN)
        self.exchange(RECHECK, dict(data=dict(MISSION, run=fresh, recheck=True)))
        reason = "Development mission unavailable."
        self.assertEqual(self.exchange(RECHECK, dict(error=reason), reject=True), reason)
        self.exchange(dict(STATUS, run=fresh), dict(data=dict(MISSION, run=fresh, recheck=True)))

    def test_invalid_confirmation_source_scope_and_ids_never_reach_the_host(self):
        self.connect()
        self.api("connection", provider="codex", model="", token="")
        missing = START.copy()
        del missing["confirmed"]
        invalid = [missing, dict(op="developInfo"), dict(INFO, id="../notes"), dict(INFO, id="a" * 65),
                   dict(INFO, token=TOKEN), dict(INFO, tenant="other"), dict(START, command="extra"),
                   dict(STATUS, run=TOKEN[:-1]), dict(STOP, run="B" * 32),
                   dict(START, input="  "), dict(START, input="é" * 2049),
                   dict(START, base="A" * 40), dict(START, token="z" * 32)]
        invalid.extend(dict(START, confirmed=value) for value in (False, 1, "true", None))
        invalid.extend(dict(START, files=files) for files in
                       ([], "src/example.rt", ["../example.rt"], ["src/../other.rt"], ["src/example.py"],
                        ["src/example.rt"] * 2, [f"src/file{i}.rt" for i in range(9)]))
        for request in invalid:
            with self.subTest(request=request):
                self.api(**request, reject=True)
        self.assertEqual(self.frames, [])
        self.exchange(INFO, dict(data=CATALOG))

    def test_retired_sequences_and_stale_requests_never_reach_stdio(self):
        self.connect()

        def capture(_frame):
            self.original = json.loads(self.mailbox.read_text())
            return dict(data=CATALOG)

        self.script.put((INFO, capture))
        self.assertEqual(self.api(**INFO, timeout=8), CATALOG)
        first, = self.frames
        self.assertEqual(self.original["seq"], first["seq"])

        def replay(**fields):
            stale = self.original.copy()
            if fields:
                stale["expires"] = time.time_ns() // 1_000_000 + 4000
            stale.update(fields)
            pending = self.mailbox.with_suffix(".pending")
            pending.write_text(json.dumps(stale))
            pending.replace(self.mailbox)
            self.heartbeat()
            self.heartbeat()
            if "expires" not in fields:
                self.assertGreater(stale["expires"], time.time_ns() // 1_000_000)
            self.mailbox.unlink(missing_ok=True)
            self.assertEqual(self.frames, [first])

        # A stale caller must fail even while holding the same lock as HTTP.
        with self.mailbox.with_name("default-developCall").open("a") as caller:
            fcntl.flock(caller, fcntl.LOCK_EX | fcntl.LOCK_NB)
            replay()
            replay(seq="c" * 32, expires=1)
            replay(seq="d" * 32, pair=different(self.pair_id))
            replay(seq="e" * 32, tenant="other")
        # A process killed between publishing and cleanup leaves no lock.
        replay(seq="f" * 32)
        self.exchange(INFO, dict(data=CATALOG))

    def test_stop_waits_for_a_status_read_and_never_resubmits(self):
        self.connect()
        started, release = Event(), Event()

        def pending(_frame):
            started.set()
            self.assertTrue(release.wait(4), "Status request was not released")
            return dict(data=dict(MISSION, stage="mission"))

        self.script.put((STATUS, pending))
        self.script.put((STOP, dict(data=dict(MISSION, stage="stopping"))))
        with ThreadPoolExecutor(max_workers=2) as pool:
            status = pool.submit(self.api, **STATUS, timeout=9)
            try:
                self.assertTrue(started.wait(3))
                stop = pool.submit(self.api, **STOP, timeout=9)
                self.assertFalse(stop.done())
                # Keep the first exchange in flight across the second HTTP
                # dispatch. The host can only service one envelope at a time.
                time.sleep(0.35)
            finally:
                release.set()
            self.assertEqual(status.result()["stage"], "mission")
            self.assertEqual(stop.result()["stage"], "stopping")
        self.assertEqual([frame["request"] for frame in self.frames], [STATUS, STOP])

    def test_stop_expires_without_publishing_if_the_channel_stays_busy(self):
        self.connect()
        with self.mailbox.with_name("default-developCall").open("a") as caller:
            fcntl.flock(caller, fcntl.LOCK_EX | fcntl.LOCK_NB)
            before = time.monotonic()
            error = self.api(**STOP, reject=True, timeout=5)
            self.assertGreaterEqual(time.monotonic() - before, 0.9)
            self.assertIn("Reopen", error)
            self.assertFalse(self.mailbox.exists())
        self.exchange(INFO, dict(data=CATALOG))
        self.assertEqual(len(self.frames), 1)

    def test_busy_channel_does_not_queue_another_start(self):
        self.connect()
        self.api("connection", provider="codex", model="", token="")
        with self.mailbox.with_name("default-developCall").open("a") as caller:
            fcntl.flock(caller, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertIn("operation", self.api(**START, reject=True))
            self.assertFalse(self.mailbox.exists())
        self.exchange(INFO, dict(data=CATALOG))

    def test_previous_response_cannot_complete_a_different_request(self):
        self.connect()
        self.exchange(INFO, dict(data=CATALOG))
        previous = self.frames[-1]["seq"]
        self.exchange(INFO, dict(seq=previous, data=CATALOG), reject=True)

    def test_wrong_response_pair_cannot_complete_the_current_request(self):
        self.connect()
        self.exchange(INFO, dict(pair=different(self.pair_id), data=CATALOG), reject=True)

    def test_lost_codex_pair_invalidates_an_in_flight_response(self):
        self.connect()

        def retire(_frame):
            self.codex.disconnect()
            return dict(data=CATALOG)

        self.exchange(INFO, retire, reject=True)
        self.api(**INFO, reject=True)
        self.assertEqual(len(self.frames), 1)


if __name__ == "__main__":
    unittest.main()

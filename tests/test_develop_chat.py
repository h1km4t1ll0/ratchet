"""Private host adapter tests. Only local Git and synthetic process/bridge fixtures."""

import asyncio
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import AsyncMock, Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "runtime/develop"))
sys.path.insert(0, str(ROOT / "runtime/codex"))
import bridge
import chat_host
import develop
from session import mission_receipt
from artifacts import save_private


PAIR = "cd" * 16
TENANT = "demo-one"
FILES = ["src/main.rt", "src/tasks/review.rt"]
GOAL = 'Keep "notes" literal. ✓\n$(exit 1)'
CHAT = "notes_2"
TIP = "b" * 40


def frame(request, n=1, **overrides):
    data = dict(pair=PAIR, tenant=TENANT, seq=f"{n:032x}",
                expires=int(time.time() * 1000) + 5000, request=request)
    return {**data, **overrides}


def start(info, **overrides):
    request = dict(op="developStart", id=CHAT, input=GOAL, files=FILES[:1],
                   token=info["token"], base=info["base"], confirmed=True)
    return {**request, **overrides}


class Host(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for source in FILES:
            path = self.root / source
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("original\n")
        self.git("init", "--template=", "-q")
        self.git("add", "src")
        self.git("commit", "-qm", "Start")
        self.base = self.git("rev-parse", "HEAD")
        self.host = chat_host.Host(self.root, TENANT, FILES.copy())
        self.host.bind(PAIR)
        self.n = 0
        self.launch = self.enter_patch(patch.object(chat_host, "Popen", side_effect=self.child))

    def enter_patch(self, mock):
        value = mock.start()
        self.addCleanup(mock.stop)
        return value

    def git(self, *args):
        return subprocess.check_output(["git", "-c", "user.name=Developer", "-c",
            "user.email=dev@example.invalid", "-c", "core.hooksPath=/dev/null", *args],
            cwd=self.root, text=True, stderr=subprocess.PIPE,
            env=dict(PATH=os.defpath, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")).strip()

    def child(self, command, **options):
        self.proc = Mock()
        self.proc.poll.return_value = None
        self.payload = json.load(options["stdin"])
        self.run = Path(options["cwd"])
        self.assertEqual(self.run.parent, self.root / "build/chat-develop" / TENANT)
        self.assertEqual(self.run.stat().st_mode & 0o777, 0o700)
        self.assertRegex(self.run.name, r"^draft-[a-zA-Z0-9_-]+$")
        self.assertEqual(command, [sys.executable, "-I", "-B", str(Path(chat_host.__file__).resolve())])
        self.assertFalse(options.get("shell"))
        self.assertIs(options["start_new_session"], True)
        self.assertEqual(options["stdout"], subprocess.DEVNULL)
        self.assertEqual(options["stderr"], subprocess.DEVNULL)
        self.assertNotIn("RATCHET_TENANT", options["env"])
        self.assertNotIn("COMPOSE_FILE", options["env"])
        return self.proc

    def ask(self, request, *, fail=False, **changes):
        self.n += 1
        packet = frame(request, self.n, **changes)
        reply = self.host.handle(packet)
        key = "error" if fail else "data"
        self.assertEqual(set(reply), {"pair", "seq", key}, reply)
        self.assertEqual((reply["pair"], reply["seq"]), (PAIR, packet["seq"]))
        return reply[key]

    def info(self, chat=CHAT):
        return self.ask(dict(op="developInfo", id=chat))

    def test_memory_warning_is_advisory_and_part_of_the_catalog_only(self):
        self.assertNotIn("lowMemory", self.info())
        self.host = chat_host.Host(self.root, TENANT, FILES.copy(), low_memory=True)
        self.host.bind(PAIR)
        self.assertIs(self.info()["lowMemory"], True)
        self.launch.assert_not_called()
        self.assertNotIn("lowMemory", self.begin())
        self.assertNotIn("lowMemory", self.payload)

    def begin(self):
        self.approval = self.info()
        self.mission = self.ask(start(self.approval))
        return self.mission

    def status(self, stop=False, **changes):
        request = dict(op="developStop" if stop else "developStatus", id=CHAT, run=self.mission["run"])
        return self.ask({**request, **changes}, fail=bool(changes))

    def progress(self, stage="ready", **changes):
        task = dict(prompt="private", reviewNote="private", outline=["private"] * 4, completed=4,
                    callLimit=16, callsUsed=5, workerCalls=[1] * 5, reviewState="approved")
        record = dict(branch="hex/" + self.run.name, goal=GOAL, files=FILES[:1], base=self.base,
                      stage=stage, mode="full", diff="+<button>\n", revision=TIP, task=task,
                      chat=["private"], reviewNote="private", error="private", checkStage="proof")
        record.update(changes)
        save_private(self.run / "change.diff", record["diff"].encode())
        save_private(self.run / "progress.json", json.dumps(record).encode())

    def test_exact_handshake_scope_and_single_use_approval(self):
        self.assertEqual(self.host.handle(dict(pair=PAIR, tenant=TENANT, ping=True)), dict(pair=PAIR, ok=True))
        info = self.info()
        self.assertRegex(info["token"], "^[a-f0-9]{32}$")
        self.assertEqual(info, dict(base=self.base, files=FILES, busy=False, token=info["token"], current=None,
                                    focusBytes={path: 4096 for path in FILES}))
        job = self.ask(start(info))
        self.assertEqual(job, dict(run=info["token"], base=self.base, files=FILES[:1], goal=GOAL, stage="starting"))
        self.assertEqual(self.payload, dict(tenant=TENANT, goal=GOAL, files=FILES[:1], base=self.base))
        self.assertEqual(self.info()["current"], job)
        other = self.info("another-chat")
        self.assertIsNone(other["current"])
        self.assertTrue(other["busy"])
        self.ask(start(other, id="another-chat"), fail=True)
        self.proc.poll.return_value = 1
        self.ask(start(info), fail=True)
        self.launch.assert_called_once()

    def test_request_expiry_pair_tenant_sequence_and_confirmation(self):
        info = self.info()
        for changes in (dict(pair="1" * 32), dict(tenant="other"), dict(seq="not-an-id")):
            with self.assertRaises(ValueError):
                self.host.handle(frame(start(info), 5, **changes))
        self.ask(start(info), fail=True, expires=0)
        self.ask(start(info), fail=True, seq=f"{self.n:032x}")
        for changes in (dict(confirmed=1), dict(confirmed=False), dict(input="  "), dict(input="雪" * 1500),
                        dict(files=[]), dict(files=[FILES[0]] * 2), dict(files=["src/extra.rt"]),
                        dict(files=["../src/main.rt"]), dict(base=TIP), dict(token="a" * 32),
                        dict(id="other"), dict(op="chat"), dict(id="../bad"), dict(args="--verify interface")):
            with self.subTest(changes=changes):
                self.ask(start(self.info(), **changes), fail=True)
        old = self.info()
        self.info()
        self.ask(start(old), fail=True)
        valid = self.info()
        with patch.object(chat_host.time, "monotonic", return_value=time.monotonic() + 121):
            self.ask(start(valid), fail=True)
        self.launch.assert_not_called()

    def test_an_uncertain_launch_or_lost_reply_is_never_replayed(self):
        info = self.info()
        request = start(info)
        self.launch.side_effect = OSError("private command")
        self.assertNotIn("private command", self.ask(request, fail=True))
        self.ask(request, fail=True)
        self.launch.assert_called_once()

    def test_allowlist_is_fixed_to_committed_public_files(self):
        for files in ([], FILES * 2, ["src/missing.rt"], ["src/key.rt"], ["src/../main.rt"], ["README.md"]):
            with self.subTest(files=files), self.assertRaises(ValueError):
                chat_host.Host(self.root, TENANT, files)
        with self.assertRaises(ValueError):
            chat_host.Host(self.root, "../tmp", FILES)
        request = start(self.info())
        self.git("commit", "--allow-empty", "-qm", "Different HEAD")
        self.ask(request, fail=True)
        self.launch.assert_not_called()

    def test_private_parent_must_not_follow_links(self):
        (self.root / "build").mkdir()
        (self.root / "build/chat-develop").symlink_to(self.root / "src", target_is_directory=True)
        self.ask(start(self.info()), fail=True)
        self.assertFalse((self.root / "src" / TENANT).exists())
        self.launch.assert_not_called()

    def test_status_is_bound_to_the_run_and_diff_released_only_after_success(self):
        self.begin()
        self.status(id="other")
        self.status(stop=True, run="f" * 32)
        self.proc.terminate.assert_not_called()
        self.progress("verifying")
        progress = self.status()
        self.assertEqual((progress["stage"], progress["checkStage"]), ("verifying", "proof"))
        self.assertEqual(progress["task"]["workerCalls"], [1] * 5)
        self.assertNotIn("private", json.dumps(progress))
        for key in ("diff", "revision", "branch", "pr"):
            self.assertNotIn(key, progress)
        self.progress()
        self.assertNotIn("diff", self.status())
        self.proc.poll.return_value = 0
        # A synthetic progress record alone cannot prove there is a commit.
        self.assertEqual(self.status()["stage"], "stopped")
        self.begin()
        self.finish_worker()
        self.proc.poll.return_value = 0
        done = self.status()
        self.assertEqual((done["stage"], done["revision"], done["branch"], done["diff"]),
                         ("ready", self.git("-C", str(self.run / "checkout"), "rev-parse", "HEAD"),
                          "hex/" + self.run.name, (self.run / "change.diff").read_text()))
        self.assertNotIn("private", json.dumps(done))
        self.assertFalse(self.info()["busy"])

    def test_nonzero_exit_or_unconfirmed_receipt_never_releases_any_change(self):
        for changes, exit_code in [({}, 1), (dict(stage="applying"), 0), (dict(mode="interface"), 0),
                                   (dict(base=TIP), 0), (dict(goal="other"), 0), (dict(files=FILES), 0),
                                   (dict(branch="hex/other"), 0), (dict(task=dict(reviewState="approved")), 0),
                                   (dict(revision="wrong"), 0)]:
            with self.subTest(changes=changes):
                self.begin()
                self.progress(**changes)
                self.proc.poll.return_value = exit_code
                final = self.status()
                self.assertEqual(final["stage"], "stopped")
                self.assertFalse({"diff", "revision", "branch", "pr"} & final.keys())

    def test_mixed_or_oversized_diffs_are_never_published(self):
        self.begin()
        self.progress()
        save_private(self.run / "change.diff", b"unrelated")
        self.proc.poll.return_value = 0
        self.assertEqual(self.status()["stage"], "stopped")
        self.begin()
        self.finish_worker()
        self.proc.poll.return_value = 0
        with patch.object(chat_host, "_DIFF_LIMIT", 4):
            self.assertEqual(self.status()["stage"], "ready")
        self.assertNotIn("diff", self.status())

    def test_stop_is_idempotent_and_does_not_release_a_racing_result(self):
        self.begin()
        self.assertEqual(self.status(stop=True)["stage"], "stopping")
        self.assertEqual(self.status(stop=True)["stage"], "stopping")
        self.proc.terminate.assert_called_once_with()
        self.progress()
        self.proc.poll.return_value = 0
        self.assertEqual(self.status()["stage"], "stopped")
        self.assertNotIn("diff", self.status())

    def test_only_the_failed_stage_and_safe_log_identifier_reach_chat(self):
        for step in ("setup", "proof", "tests", "prepare", "private failure"):
            with self.subTest(step=step):
                self.begin()
                self.progress("stopped", checkStage=step, stopReason="private detail")
                save_private(self.run / "checks.log", b"private host log contents")
                self.proc.poll.return_value = 1
                result = self.status()
                expected = step if step in ("setup", "proof", "tests") else "interrupted"
                self.assertEqual((result["stage"], result["reason"]), ("stopped", expected))
                self.assertEqual(result.get("log"), self.run.name if step == "proof" else None)
                self.assertFalse({"diff", "pr", "branch", "revision", "stopReason"} & result.keys())
                self.assertNotIn("private", json.dumps(result))
                self.assertIsNone(self.info("another-chat")["current"])

    def test_a_missing_or_linked_log_never_gets_a_path_in_chat(self):
        for linked in (False, True):
            self.begin()
            self.progress("stopped", checkStage="proof")
            if linked:
                (self.run / "checks.log").symlink_to(self.run / "progress.json")
            self.proc.poll.return_value = 1
            self.assertEqual(self.status()["reason"], "proof")
            self.assertNotIn("log", self.status())

    def test_cancelled_and_rejected_missions_have_distinct_terminal_reasons(self):
        self.begin()
        self.progress("stopped", checkStage=None, task=dict(reviewState="rejected"))
        self.proc.poll.return_value = 1
        self.assertEqual(self.status()["reason"], "review")
        self.begin()
        self.progress("verifying")
        self.assertNotIn("reason", self.status(stop=True))
        self.proc.poll.return_value = 1
        self.assertEqual(self.status()["reason"], "cancelled")
        self.assertNotIn("log", self.status())

    def test_disconnect_waits_for_child_cleanup(self):
        self.begin()
        self.host.close()
        self.proc.terminate.assert_called_once_with()
        self.proc.wait.assert_called_once()

    def test_child_uses_only_fixed_mission_options_and_approved_revision(self):
        self.begin()
        with patch.object(develop, "propose") as propose:
            chat_host.worker(self.root, self.run, io.BytesIO(json.dumps(self.payload).encode()))
        propose.assert_called_once_with(self.root, self.run, FILES[:1], GOAL, "full",
                                        mission=True, watch=True, approved_base=self.base)

    def finish_worker(self, summary="For review. 雪 <b>only text</b>"):
        def fake_mission(prompt):
            task = dict(id="mission", runId="a1" * 16, prompt=prompt, status="completed", phases=4,
                        completed=4, callLimit=16, callsUsed=5, workerCalls=[1] * 5, parallelism=2,
                        reviewState="approved", reviewNote="private", repairs=0)
            proposal = dict(title="Change sample ✓", summary=summary,
                            edits=[dict(path=FILES[0], old="original", input="replacement")])
            receipt = dict(task=task, reports=["private"] * 3 + [json.dumps(proposal)],
                           sourceCheck=dict(repaired=False, edits=[dict(path=FILES[0], start=0, end=8, line=1)]))
            return mission_receipt(json.dumps(receipt).encode(), prompt, 5)

        def check(root, checkout, run, mode, on_stage):
            self.assertEqual((root, run, mode), (self.root, self.run, "full"))
            self.assertEqual((checkout / FILES[0]).read_text(), "replacement\n")
            on_stage("proof")
            self.assertEqual(self.status()["checkStage"], "proof")
            self.assertEqual(self.status()["patchStats"], [[1, 1]])
            self.assertNotIn("diff", self.status())
            self.assertNotIn("pr", self.status())

        with patch.object(develop, "HexSession") as sessions, patch.object(develop, "verify", side_effect=check), \
                patch("sys.stdout", new=io.StringIO()):
            model = sessions.return_value.__enter__.return_value
            model.calls = 5
            model.mission.side_effect = fake_mission
            chat_host.worker(self.root, self.run, io.BytesIO(json.dumps(self.payload).encode()))
        model.mission.assert_called_once()
        model.ask.assert_not_called()
        self.assertNotIn("pr", self.status())
        self.assertNotIn("diff", self.status())

    def test_real_private_checkout_receipt_and_commit_with_fake_codex_and_checks(self):
        self.begin()
        self.finish_worker()
        self.proc.poll.return_value = 0
        ready = self.status()
        self.assertEqual(ready["stage"], "ready")
        self.assertEqual(ready["revision"], self.git("-C", str(self.run / "checkout"), "rev-parse", "HEAD"))
        self.assertIn("+replacement", ready["diff"])
        self.assertEqual(ready["pr"].encode(), (self.run / "PR.md").read_bytes())
        self.assertIn("Change sample ✓", ready["pr"])
        self.assertIn("雪 <b>only text</b>", ready["pr"])
        self.assertEqual(self.info()["current"]["pr"], ready["pr"])
        self.assertIsNone(self.info("another-chat")["current"])
        self.assertNotIn("private", json.dumps(ready))
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual((self.root / FILES[0]).read_text(), "original\n")
        self.assertFalse((self.root / "build/develop").exists())

    def test_tampered_draft_or_wrong_commit_never_releases_the_patch(self):
        for case in ("text", "title", "verdict", "branch", "base", "commit", "diff", "receipt", "failed"):
            with self.subTest(case=case):
                self.begin()
                self.finish_worker()
                draft = self.run / "PR.md"
                if case == "commit":
                    self.git("-C", str(self.run / "checkout"), "commit", "-qm", "Different", "--allow-empty")
                elif case == "diff":
                    progress = json.loads((self.run / "progress.json").read_text())
                    progress["diff"] += "+unverified\n"
                    save_private(self.run / "progress.json", json.dumps(progress).encode())
                    save_private(self.run / "change.diff", progress["diff"].encode())
                elif case == "receipt":
                    receipt = json.loads((self.run / "mission.json").read_bytes())
                    receipt["reports"][0] = "Unrelated report."
                    save_private(self.run / "mission.json", json.dumps(receipt).encode())
                elif case != "failed":
                    old = dict(text="For review.", title="Change sample", verdict="Rattle verdict passed.",
                               branch="hex/" + self.run.name, base=self.base)[case]
                    raw = draft.read_text()
                    self.assertIn(old, raw)
                    save_private(draft, raw.replace(old, "other").encode())
                self.proc.poll.return_value = int(case == "failed")
                result = self.status()
                self.assertEqual(result["stage"], "stopped")
                self.assertFalse({"diff", "revision", "branch", "pr"} & result.keys())

    def test_draft_limit_counts_utf8_bytes_and_never_truncates(self):
        self.begin()
        self.finish_worker()
        self.proc.poll.return_value = 0
        draft = (self.run / "PR.md").read_text()
        self.assertLess(len(draft), len(draft.encode()))
        with patch.object(chat_host, "_PR_LIMIT", len(draft)):
            result = self.status()
        self.assertEqual(result["stage"], "ready")
        self.assertIn("diff", result)
        self.assertNotIn("pr", result)

    def test_credential_like_proposal_metadata_stays_private(self):
        self.begin()
        self.finish_worker("sk-" + "x" * 25)
        self.proc.poll.return_value = 0
        self.assertNotIn("pr", self.status())
        self.assertNotIn("sk-", json.dumps(self.status()))

    def test_wire_limit_includes_escaping_and_line_delimiter(self):
        reply = dict(pair=PAIR, seq="a" * 32, data={"pr": "雪" * 10_000})
        self.assertEqual(json.loads(chat_host._line(reply)), reply)
        reply["data"]["pr"] = "\x01" * 200_000
        wire = chat_host._line(reply)
        self.assertLessEqual(len(wire), 1024 * 1024)
        self.assertTrue(wire.endswith(b"\n"))
        self.assertEqual(set(json.loads(wire)), {"pair", "seq", "error"})

    def test_stale_base_before_or_during_checkout_stops_before_model_access(self):
        run = self.root / "test-run"
        run.mkdir()
        with patch.object(develop, "Checkout") as checkout, patch.object(develop, "HexSession") as model:
            with self.assertRaises(ValueError):
                develop.propose(self.root, run, FILES, GOAL, "full", mission=True, approved_base=TIP)
            checkout.assert_not_called()
            checkout.return_value.base = TIP
            with self.assertRaises(ValueError):
                develop.propose(self.root, run, FILES, GOAL, "full", mission=True, approved_base=self.base)
            checkout.return_value.sources.assert_not_called()
            model.assert_not_called()


class Pair(unittest.IsolatedAsyncioTestCase):
    async def test_only_explicit_develop_option_can_launch_the_tenant_control_pipe(self):
        for args in ([], ["--develop", *FILES]):
            with self.subTest(args=args), patch.object(sys, "argv", ["bridge.py", *args]), \
                    patch.dict(os.environ, {"RATCHET_TENANT": TENANT}), \
                    patch.object(bridge.shutil, "which", return_value="fake-codex"), \
                    patch.object(bridge, "low_docker_memory", return_value=True) as memory, \
                    patch.object(bridge, "session", AsyncMock(return_value="fake")), \
                    patch.object(bridge.asyncio, "create_subprocess_exec", AsyncMock()) as spawn, \
                    patch.object(bridge, "close", AsyncMock()), patch.object(bridge, "pair", AsyncMock()) as pair, \
                    patch.object(chat_host, "Host") as host, patch("sys.stdout", new=io.StringIO()):
                host.return_value.serve = AsyncMock()
                await bridge.main()
                self.assertEqual(spawn.await_count, 1)
                command = spawn.await_args.args
                self.assertEqual(command[-1], "codex-bridge")
                self.assertIn("RATCHET_TENANT=" + TENANT, command)
                callback = pair.await_args.args[2]
                if args:
                    memory.assert_called_once_with()
                    host.assert_called_once_with(bridge.ROOT, TENANT, FILES, low_memory=True)
                    await callback(PAIR)
                    self.assertEqual(spawn.await_args.args, (*command[:-1], "develop-bridge", PAIR))
                    host.return_value.bind.assert_called_once_with(PAIR)
                    host.return_value.serve.assert_awaited_once()
                    host.return_value.close.assert_called_once()
                else:
                    memory.assert_not_called()
                    self.assertIsNone(callback)
                    host.assert_not_called()

    async def test_duplicate_json_keys_rejected_before_dispatch(self):
        host = Mock()
        peer = Mock()
        peer.stdout.readline = AsyncMock(return_value=b'{"pair":"a","pair":"b"}\n')
        with self.assertRaises(ValueError):
            await chat_host.Host.serve(host, peer)
        host.handle.assert_not_called()

    async def test_control_pipe_only_after_opted_in_handshake_and_closed_on_disconnect(self):
        queue = asyncio.Queue()
        started = asyncio.Event()
        stopped = asyncio.Event()
        async def service(pair):
            self.assertEqual(pair, PAIR)
            started.set()
            try:
                await asyncio.Future()
            finally:
                stopped.set()
        async def read(_):
            frame = await queue.get()
            if frame is None:
                raise EOFError
            return frame
        with patch.object(bridge, "read", read), patch.object(bridge, "write", AsyncMock()) as write:
            work = asyncio.create_task(bridge.pair(None, "fake", service))
            await asyncio.sleep(0)
            self.assertFalse(started.is_set())
            await queue.put(dict(ping=True, slots=2, active="", pair=PAIR))
            await asyncio.wait_for(started.wait(), 2)
            write.assert_awaited_once_with(None, dict(ok=True, slots=2, pair=PAIR))
            await queue.put(None)
            with self.assertRaises(EOFError):
                await asyncio.wait_for(work, 2)
            self.assertTrue(stopped.is_set())


if __name__ == "__main__":
    unittest.main()

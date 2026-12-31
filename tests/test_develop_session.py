"""Exercise the disposable Hex protocol without Docker or a signed-in CLI."""

import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("develop_session", ROOT / "runtime/develop/session.py")
session = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(session)

MISSION = '  Inspect "input".\nUse the literal $HOME. λ  '
LOCATION = dict(path="src/main.rt", start=0, end=3, line=1)


def receipt(**changes):
    task = dict(id="mission", runId="a1" * 16, prompt=MISSION, phases=4, completed=4,
                status="completed", updated=123456, error="", callLimit=16, callsUsed=5,
                meteredCalls=3, reportedTokens=42, dependencies=[[], [1], [1], [1, 2, 3]],
                parallelism=2, reviewState="approved", reviewKey="b" * 32,
                repairs=0, reviewNote="Matches the request.")
    task.update(changes)
    return dict(task=task, reports=["Plan", "First λ", "Second", '  {"result":"λ"}\n'],
                sourceCheck=dict(repaired=False, edits=[LOCATION]))


class SessionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "trusted"
        self.workspace = self.root.parent / "staging space"
        self.workspace.mkdir()
        (self.workspace / "input").write_text("only this")
        for path in ("runtime/develop/compose.yaml", "runtime/codex/bridge.py",
                     "deploy/postgres/init.sql", "deploy/postgres/personal.psql", "deploy/postgres/scout.psql", "deploy/postgres/inbox.psql", "deploy/postgres/mail.psql", "deploy/postgres/agenda.psql", "deploy/postgres/interests.psql", "deploy/postgres/agenda_worker.psql", "deploy/postgres/reports.psql",
                     "build/runtime/ratchet"):
            target = self.root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.touch(mode=0o700)

        self.api = []
        self.commands = []
        self.bridge = Mock(pid=7321)
        self.bridge.poll.return_value = None
        self.start = self.mock("Popen", return_value=self.bridge)
        self.run = self.mock("run", side_effect=self.compose)
        kill = patch.object(session.os, "killpg")
        self.kill = kill.start()
        self.addCleanup(kill.stop)
        self.busy = False
        self.fail_at = ""
        self.calls = 0
        self.increment = 2
        self.stale = False
        self.answer = '  {"result":"λ"}\n'
        self.missions = []
        self.receipt = json.dumps(receipt()).encode()
        self.mission_calls = 5

    def mock(self, name, **kwargs):
        stub = patch.object(session.subprocess, name, **kwargs)
        self.addCleanup(stub.stop)
        return stub.start()

    def open(self, steps=4):
        return session.HexSession(self.root, self.workspace, steps)

    def compose(self, cmd, *, env, cwd, timeout, input=None, **kwargs):
        self.assertEqual(cmd[:2], ["docker", "compose"])
        self.assertNotEqual(cwd, self.workspace)
        if cmd[-1] == "develop-mission":
            self.assertTrue(16 * 225 <= timeout <= 4500)
        else:
            self.assertTrue(0 < timeout <= 600)
        self.assertNotIn("live", env.values())
        self.assertEqual(Path(env["COMPOSE_FILE"]), self.root / "runtime/develop/compose.yaml")
        self.assertEqual(env["COMPOSE_DISABLE_ENV_FILE"], "1")
        self.assertEqual(Path(env["COMPOSE_ENV_FILES"]).read_bytes(), b"")
        self.assertEqual(env["HEX_WORKSPACE"], str(self.workspace))
        self.commands.append(cmd)
        out = b""
        if "ps" in cmd:
            self.configured = False
            self.calls = 0
            if self.busy:
                out = b"previous\n"
        if "psql" in cmd:
            self.assertIn(env["HEX_GATEWAY"].encode(), input)
            self.assertNotIn(env["HEX_GATEWAY"], " ".join(cmd))
        if cmd[-1] == "develop-mission":
            self.assertEqual(cmd[cmd.index("exec"):],
                             ["exec", "-T", "engine", "/app/bin/ratchet", "develop-mission"])
            self.assertTrue(input.endswith(b"\n"))
            self.assertEqual(input.count(b"\n"), 1)
            self.missions.append(json.loads(input))
            self.calls = self.mission_calls
            if self.fail_at == "mission":
                raise subprocess.TimeoutExpired(cmd, timeout)
            if self.fail_at == "exit":
                raise subprocess.CalledProcessError(1, cmd)
            if self.fail_at == "disconnect":
                self.bridge.poll.return_value = 1
            out = self.receipt
        elif "exec" in cmd and "engine" in cmd:
            request = json.loads(input)
            self.api.append(request)
            op = request["op"]
            if self.fail_at == op:
                raise subprocess.TimeoutExpired(cmd, timeout)
            out = json.dumps(self.handle(op)).encode()
        elif self.fail_at in cmd:
            raise subprocess.CalledProcessError(1, cmd)
        return subprocess.CompletedProcess(cmd, 0, stdout=out)

    def handle(self, op):
        if op == "taskStatus":
            return self.final_task
        if op == "state":
            config = dict(provider="offline", model="", key=False)
            if self.configured:
                config.update(provider="codex", model="Codex", toolProtocol="json",
                              tools="write" if self.stale else "list,read,search",
                              steps=self.steps, canPropose=False)
            return dict(project="", sessions=[], plugin=False, mcpServers=[], config=config)
        if op == "models":
            return ["Codex"]
        if op == "chat":
            self.calls += self.increment
            return self.answer
        if op == "stats":
            return dict(usage=dict(count=self.calls, failed=0))
        self.assertIn(op, ("connection", "limits", "permissions"))
        if op == "limits":
            self.steps = self.api[-1]["steps"]
        if op == "connection":
            self.configured = True
        return True

    def test_isolation_and_exact_conversation(self):
        names = ("COMPOSE_PROJECT_NAME", "COMPOSE_FILE", "RATCHET_PROJECT", "RATCHET_MODEL",
                 "RATCHET_TENANT", "OPENAI_API_KEY", "POSTGRES_PASSWORD", "PYTHONPATH")
        with patch.dict(os.environ, dict.fromkeys(names, "live")), self.open() as hex_session:
            args, kwargs = self.start.call_args
            self.assertIn(str(self.root / "runtime/codex/bridge.py"), args[0])
            self.assertTrue(kwargs["start_new_session"])
            env = kwargs["env"]
            self.assertNotIn("live", env.values())
            self.assertEqual(env["COMPOSE_PROJECT_NAME"],
                             self.run.call_args.kwargs["env"]["COMPOSE_PROJECT_NAME"])
            self.assertEqual(len({env["HEX_KEY"], env["HEX_PG"], env["HEX_GATEWAY"]}), 3)
            text = 'Read "input".\nUse the literal $HOME. λ'
            for count in (2, 4):
                self.assertEqual(hex_session.ask(text, "id_2"), self.answer)
                self.assertEqual(hex_session.calls, count)
            self.assertIn(dict(op="chat", id="id_2", input=text, intent="chat", access="read"),
                          self.api)
            self.assertIn(dict(op="limits", steps="4"), self.api)
            self.assertIn(dict(op="permissions", tools="list,read,search"), self.api)
            self.assertIn(dict(op="connection", provider="codex", token="", model=""), self.api)
        self.assertIn("down", self.commands[-1])
        self.assertIn("--volumes", self.commands[-1])
        self.bridge.send_signal.assert_called_once_with(signal.SIGINT)
        with self.assertRaises(RuntimeError):
            hex_session.ask(text, "id_2")

    def test_invalid_steps_or_workspace_does_not_start(self):
        for value in (0, 41, True, 2.5):
            with self.assertRaises(ValueError), self.open(value):
                self.fail()
        for name in (".git", "linked"):
            path = self.workspace / name
            if name == ".git":
                path.touch()
            else:
                path.symlink_to(self.root)
            with self.assertRaises(ValueError), self.open():
                self.fail()
            path.unlink()
        self.run.assert_not_called()
        self.start.assert_not_called()

    def test_bad_inputs_never_reach_chat(self):
        with self.open() as agent:
            for text, chat in (("x", "bad/id"), (" ", "ok"), ("/help", "ok"), ("λ" * 8193, "ok")):
                with self.assertRaises(ValueError):
                    agent.ask(text, chat)
        self.assertNotIn("chat", [r["op"] for r in self.api])

    def test_never_tears_down_an_occupied_project(self):
        self.busy = True
        with self.assertRaises(RuntimeError), self.open():
            self.fail()
        self.assertEqual(len(self.commands), 1)
        self.assertIn("ps", self.commands[0])
        self.start.assert_not_called()

    def test_partial_start_is_cleaned(self):
        self.fail_at = "psql"
        with self.assertRaises(RuntimeError), self.open():
            self.fail()
        self.assertIn("down", self.commands[-1])
        self.start.assert_not_called()

    def test_wrong_permissions_prevent_chat(self):
        self.stale = True
        with self.assertRaises(RuntimeError), self.open():
            self.fail()
        self.assertIn("down", self.commands[-1])

    def test_no_local_response_or_over_budget(self):
        for increment in (0, 5):
            self.increment = increment
            self.calls = 0
            with self.assertRaises(RuntimeError), self.open() as agent:
                agent.ask("test", "check")
        self.assertEqual([r["op"] for r in self.api].count("chat"), 2)

    def test_pair_loss_and_timeout_never_retry(self):
        with self.assertRaises(RuntimeError), self.open() as agent:
            self.bridge.poll.return_value = 1
            agent.ask("test", "check")
        self.bridge.poll.return_value = None
        self.bridge.wait.side_effect = [subprocess.TimeoutExpired("bridge", 3), 0]
        self.fail_at = "chat"
        with self.assertRaises(RuntimeError), self.open() as agent:
            agent.ask("test", "check")
        self.assertEqual([r["op"] for r in self.api].count("chat"), 1)
        self.kill.assert_called_once_with(self.bridge.pid, signal.SIGKILL)
        self.assertIn("down", self.commands[-1])

    def test_mission_needs_an_unused_four_step_session_and_bounded_text(self):
        with self.assertRaises(RuntimeError):
            self.open().mission(MISSION)
        with self.open(steps=3) as agent:
            with self.assertRaises(RuntimeError):
                agent.mission(MISSION)
        with self.open() as agent:
            for prompt in (None, 42, " \n ", "λ" * 4097):
                with self.assertRaises(ValueError):
                    agent.mission(prompt)
            agent.ask("Earlier request", "chat")
            with self.assertRaises(RuntimeError):
                agent.mission(MISSION)
        self.assertEqual(self.missions, [])

    def test_one_mission_preserves_order_and_disables_more_requests(self):
        for repairs, calls, prompt in ((0, 5, MISSION), (1, 7, MISSION), (1, 16, "λ" * 4096)):
            expected = receipt(repairs=repairs, callsUsed=calls, prompt=prompt)
            self.receipt = json.dumps(expected, ensure_ascii=False).encode() + b"\n"
            self.mission_calls = calls
            with self.subTest(calls=calls), self.open() as agent:
                self.assertEqual(agent.mission(prompt), expected)
                self.assertEqual(agent.calls, calls)
                self.assertEqual(self.missions, [dict(prompt=prompt, checkEdits=1)])
                self.assertIs(type(self.missions[0]["checkEdits"]), int)
                self.assertEqual(self.api[-1], dict(op="stats"))
                with self.assertRaises(RuntimeError):
                    agent.mission(prompt)
                with self.assertRaises(RuntimeError):
                    agent.ask("Another request", "chat")
                self.assertEqual(len(self.missions), 1)
                self.missions.clear()
        self.assertNotIn("chat", [r["op"] for r in self.api])

    def assert_mission_rejected(self):
        before = len(self.missions)
        with self.open() as agent:
            with self.assertRaises(RuntimeError):
                agent.mission(MISSION)
            self.assertIn("down", self.commands[-1])
            self.assertEqual(agent.calls, 0)
            with self.assertRaises(RuntimeError):
                agent.mission(MISSION)
            with self.assertRaises(RuntimeError):
                agent.ask("Retry", "chat")
        self.assertEqual(len(self.missions), before + 1)

    def test_invalid_or_unapproved_mission_cannot_supply_a_proposal(self):
        for change in (
            dict(id="other"), dict(runId="a" * 31), dict(runId="A" * 32), dict(runId=None),
            dict(prompt=MISSION.strip()), dict(phases=3), dict(completed=3), dict(status="running"),
            dict(reviewState="checking"), dict(repairs=2), dict(repairs=False), dict(reviewNote="  "),
            dict(reviewNote="bad\nnote"), dict(reviewNote="one\u2028two"), dict(reviewNote="one\u2029two"),
            dict(reviewNote="λ" * 257), dict(parallelism=1),
            dict(callLimit=17), dict(callsUsed=4), dict(callsUsed=5.0), dict(callsUsed=17),
            dict(repairs=1, callsUsed=6), dict(error="failed"), dict(reviewDraft="private"),
        ):
            with self.subTest(fields=tuple(change)):
                self.mission_calls = int(change.get("callsUsed", 5))
                self.receipt = json.dumps(receipt(**change)).encode()
                self.assert_mission_rejected()

    def test_malformed_mission_receipt_ends_the_session(self):
        for raw in (b"{}", b"null", b"[]", b"\xff", b"truncated", self.receipt + b"{}",
                    b'{"task":{},' + self.receipt[1:], self.receipt.replace(
                        b'"repairs": 0', b'"repairs": 1, "repairs": 0')):
            self.receipt = raw
            self.assert_mission_rejected()
        for reports in ("1234", ["a"] * 3, ["a"] * 5, [1, "b", "c", "d"],
                        ["a", " \n", "c", "d"], ["a", "b", "c", "λ" * 32769]):
            self.receipt = json.dumps(dict(receipt(), reports=reports)).encode()
            self.assert_mission_rejected()

    def test_only_a_source_correction_skips_an_initial_model_review(self):
        self.mission_calls = 6
        expected = receipt(repairs=1, callsUsed=6)
        expected["sourceCheck"]["repaired"] = True
        self.receipt = json.dumps(expected).encode()
        with self.open() as agent:
            self.assertEqual(agent.mission(MISSION), expected)
            self.assertEqual(agent.calls, 6)
        for repairs, calls in ((0, 6), (1, 5)):
            self.mission_calls = calls
            expected["task"].update(repairs=repairs, callsUsed=calls)
            self.receipt = json.dumps(expected).encode()
            self.assert_mission_rejected()

    def test_worker_calls_cover_both_correction_paths_and_legacy_receipts(self):
        for repairs, local, workers in (
            (0, False, None),
            (0, False, [1, 1, 1, 1, 1]),
            (0, False, [4, 4, 4, 1, 1]),
            (1, False, [2, 4, 3, 2, 2]),
            (1, False, [4, 4, 4, 2, 2]),
            (1, True, [1, 1, 1, 2, 1]),
            (1, True, [4, 4, 4, 2, 1]),
        ):
            with self.subTest(workers=workers):
                self.mission_calls = sum(workers) if workers else 8
                expected = receipt(repairs=repairs, callsUsed=self.mission_calls)
                expected["sourceCheck"]["repaired"] = local
                if workers is not None:
                    expected["task"]["workerCalls"] = workers
                self.receipt = json.dumps(expected).encode()
                with self.open() as agent:
                    self.assertEqual(agent.mission(MISSION), expected)
                    self.assertEqual(agent.calls, self.mission_calls)

    def test_phase_usage_preserves_partial_metering_and_combines_both_final_roles(self):
        self.mission_calls = 8
        usage = [dict(callsUsed=calls, meteredCalls=metered, reportedTokens=tokens)
                 for calls, metered, tokens in ((1, 0, 0), (3, 1, 12), (1, 1, 7), (3, 1, 23))]
        expected = receipt(repairs=1, callsUsed=8, workerCalls=[1, 3, 1, 2, 1], phaseUsage=usage)
        expected["sourceCheck"]["repaired"] = True
        self.receipt = json.dumps(expected).encode()
        with self.open() as agent:
            self.assertEqual(agent.mission(MISSION), expected)
        usage[1], usage[2] = usage[2], usage[1]
        self.receipt = json.dumps(expected).encode()
        self.assert_mission_rejected()

    def test_worker_counts_must_be_integers_within_each_budget_and_add_up(self):
        for workers in (
            None, "11111", {}, [], [1, 1, 1, 2], [1] * 6,
            [1, True, 1, 1, 1], [1, 1, 1.0, 1, 1], [1, 1, 1, "1", 1],
            [1, 1, 1, 1, None], [1, 1, 1, 1, [1]], [1, 1, 1, 1, True],
            [2, 1, 1, 1, 1], [0, 1, 2, 1, 1], [2, 0, 1, 1, 1], [1, 2, 0, 1, 1],
        ):
            with self.subTest(workers=workers):
                self.receipt = json.dumps(receipt(workerCalls=workers)).encode()
                self.assert_mission_rejected()

    def test_even_matching_totals_cannot_shift_calls_between_roles(self):
        for repairs, local, workers in (
            (0, False, [5, 1, 1, 1, 1]), (0, False, [1, 5, 1, 1, 1]), (0, False, [1, 1, 5, 1, 1]),
            (0, False, [1, 1, 1, 2, 1]), (0, False, [1, 1, 1, 1, 2]),
            (1, False, [2, 1, 1, 2, 1]), (1, False, [2, 1, 1, 1, 2]),
            (1, True, [1, 1, 1, 1, 2]), (1, True, [1, 1, 1, 2, 2]),
        ):
            with self.subTest(repairs=repairs, local=local, workers=workers):
                self.mission_calls = sum(workers)
                invalid = receipt(repairs=repairs, callsUsed=self.mission_calls, workerCalls=workers)
                invalid["sourceCheck"]["repaired"] = local
                self.receipt = json.dumps(invalid).encode()
                self.assert_mission_rejected()

    def test_unchecked_or_malformed_edit_locations_end_the_session(self):
        old = receipt()
        check = old.pop("sourceCheck")
        for invalid in (
            old, dict(receipt(), unchecked=True), dict(old, sourceCheck=None),
            dict(old, sourceCheck=dict(check, repaired=0)), dict(old, sourceCheck=dict(check, raw="one")),
            dict(old, sourceCheck=dict(edits=[LOCATION])), dict(old, sourceCheck=dict(repaired=False)),
        ):
            self.receipt = json.dumps(invalid).encode()
            self.assert_mission_rejected()
        for edits in (
            [], {}, [None], [dict(LOCATION, input="two")], [dict(path="src/a.rt", start=0, end=1)],
            [dict(LOCATION, path="../src/main.rt")], [dict(LOCATION, path="src/main.rt\n")],
            [dict(LOCATION, path="src/.hidden.rt")], [dict(LOCATION, path=None)],
            [dict(LOCATION, start=-1)], [dict(LOCATION, start=False)], [dict(LOCATION, start=3)],
            [dict(LOCATION, end=3.0)], [dict(LOCATION, end=65537)], [dict(LOCATION, line=0)],
            [dict(LOCATION, line=2)], [dict(LOCATION, line=True)],
            [LOCATION, dict(LOCATION, start=2, end=4)],
            [dict(LOCATION, start=i, end=i+1) for i in range(33)],
        ):
            with self.subTest(edits=edits):
                self.receipt = json.dumps(dict(old, sourceCheck=dict(check, edits=edits))).encode()
                self.assert_mission_rejected()

    def test_ambiguous_mission_dispatch_is_never_replayed(self):
        for failure in ("mission", "count", "disconnect"):
            self.fail_at = failure
            self.mission_calls = 6 if failure == "count" else 5
            self.assert_mission_rejected()
        self.assertNotIn("taskStatus", [request["op"] for request in self.api])

    def test_confirmed_stop_does_not_expose_provider_text_or_replay(self):
        self.fail_at = "exit"
        for state, why, expected in (
            ("failed", "Codex timed out.", "timed out"),
            ("failed", "Codex timed out. private", "before producing"),
            ("failed", "Empty Codex reply.", "usable reply"),
            ("failed", "Codex disconnected. Run ./ratchet codex on the host.", "connection"),
            ("stopped", "private", "was stopped"),
            ("interrupted", "private", "was interrupted"),
        ):
            with self.subTest(state=state, why=why), self.open() as agent:
                self.final_task = receipt(status=state, completed=2, error=why,
                                          reviewState="requested", workerCalls=[1, 2, 2, 0, 0])["task"]
                before = len(self.missions)
                with self.assertRaises(session.MissionStopped) as caught:
                    agent.mission(MISSION)
                self.assertIn(expected, caught.exception.reason)
                self.assertNotIn("private", str(caught.exception))
                self.assertNotIn(MISSION, str(caught.exception))
                self.assertEqual(len(self.missions), before + 1)
                self.assertIn("down", self.commands[-1])

    def test_explicit_rejection_reconciles_usage_before_teardown_without_replay(self):
        self.fail_at = "exit"
        self.final_task = dict(receipt()["task"], status="failed", completed=3, reviewState="rejected",
                               repairs=1, workerCalls=[1, 1, 1, 2, 0], reviewNote="private note")
        with self.open() as agent:
            with self.assertRaises(session.MissionRejected) as error:
                agent.mission(MISSION)
            self.assertEqual(error.exception.task, self.final_task)
            self.assertEqual(error.exception.calls, 5)
            self.assertNotIn("private note", str(error.exception))
            self.assertNotIn(MISSION, str(error.exception))
            self.assertIn("down", self.commands[-1])
            self.assertEqual([x["op"] for x in self.api[-2:]], ["taskStatus", "stats"])
            self.assertEqual(len(self.missions), 1)

    def test_failed_dispatch_needs_a_matching_terminal_record_and_usage(self):
        self.fail_at = "exit"
        rejected = dict(receipt()["task"], status="failed", completed=3, reviewState="rejected",
                        repairs=1, workerCalls=[1, 1, 1, 2, 0])
        for task in (None, {}, dict(rejected, prompt="old"), dict(rejected, status="running"),
                     dict(rejected, reviewState="checking"), dict(rejected, workerCalls=[1, 1, 2, 2, 0]), rejected):
            with self.subTest(task=task), self.open() as agent:
                self.final_task = task
                self.mission_calls = 6 if task == rejected else 5
                with self.assertRaisesRegex(RuntimeError, "command failed") as error:
                    agent.mission(MISSION)
                self.assertNotIsInstance(error.exception, session.MissionRejected)
                self.assertIn("down", self.commands[-1])
        self.assertEqual(len(self.missions), 7)

    def test_ambiguous_phase_usage_cannot_confirm_a_rejection(self):
        self.fail_at = "exit"
        usage = [dict(callsUsed=n, meteredCalls=1, reportedTokens=10) for n in (1, 1, 1, 2)]
        self.final_task = receipt(status="failed", completed=3, reviewState="rejected", repairs=1,
                                  workerCalls=[1, 1, 1, 2, 0], phaseUsage=usage)["task"]
        with self.open() as agent, self.assertRaisesRegex(RuntimeError, "command failed"):
            agent.mission(MISSION)
        self.assertEqual(len(self.missions), 1)

    def test_mission_checks_pairing_before_dispatch_and_requires_usage_afterward(self):
        with self.open() as agent:
            self.bridge.poll.return_value = 1
            with self.assertRaises(RuntimeError):
                agent.mission(MISSION)
            self.assertEqual(self.missions, [])
            self.assertIn("down", self.commands[-1])
        self.bridge.poll.return_value = None
        with self.open() as agent:
            self.fail_at = "stats"
            with self.assertRaises(RuntimeError):
                agent.mission(MISSION)
            self.assertEqual(self.missions, [dict(prompt=MISSION, checkEdits=1)])
            self.assertIn("down", self.commands[-1])
            self.assertEqual(agent.calls, 0)


if __name__ == "__main__":
    unittest.main()

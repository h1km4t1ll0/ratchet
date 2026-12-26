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


class SessionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "trusted"
        self.workspace = self.root.parent / "staging space"
        self.workspace.mkdir()
        (self.workspace / "input").write_text("only this")
        for path in ("runtime/develop/compose.yaml", "runtime/codex/bridge.py",
                     "deploy/postgres/init.sql", "deploy/postgres/reports.psql",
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

    def mock(self, name, **kwargs):
        stub = patch.object(session.subprocess, name, **kwargs)
        self.addCleanup(stub.stop)
        return stub.start()

    def open(self, steps=4):
        return session.HexSession(self.root, self.workspace, steps)

    def compose(self, cmd, *, env, cwd, timeout, input=None, **kwargs):
        self.assertEqual(cmd[:2], ["docker", "compose"])
        self.assertNotEqual(cwd, self.workspace)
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
            if self.busy:
                out = b"previous\n"
        if "psql" in cmd:
            self.assertIn(env["HEX_GATEWAY"].encode(), input)
            self.assertNotIn(env["HEX_GATEWAY"], " ".join(cmd))
        if "exec" in cmd and "engine" in cmd:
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
        if op == "state":
            config = dict(provider="offline", model="", key=False)
            if self.configured:
                config.update(provider="codex", model="Codex", toolProtocol="json",
                              tools="write" if self.stale else "list,read,search",
                              steps="4", canPropose=False)
            return dict(project="", sessions=[], plugin=False, mcpServers=[], config=config)
        if op == "models":
            return ["Codex"]
        if op == "chat":
            self.calls += self.increment
            return self.answer
        if op == "stats":
            return dict(usage=dict(count=self.calls, failed=0))
        self.assertIn(op, ("connection", "limits", "permissions"))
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


if __name__ == "__main__":
    unittest.main()

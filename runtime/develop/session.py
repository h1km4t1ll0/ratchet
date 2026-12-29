"""Disposable Ratchet CLI conversations over the existing Codex bridge."""

import json
import os
from pathlib import Path
import re
import secrets
import signal
import stat
import subprocess
import sys
import tempfile
import time

if __package__:
    from .mission_receipts import MISSION_WORKERS, _text, _unique_fields, mission_receipt, profile, valid_worker_calls
else:
    # This file can be loaded directly by path from an isolated Python process.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from mission_receipts import MISSION_WORKERS, _text, _unique_fields, mission_receipt, profile, valid_worker_calls

TOOLS = "list,read,search"
ASK_SECONDS = 600
# Allow all 16 turns to run sequentially at the engine's four-minute limit.
MISSION_SECONDS = 4200


def check_stage(path: Path, sources=None):
    """Only independent, unchanged copies belong in the read-only workspace."""
    changed = "Staged sources no longer match the selected revision."
    if path.resolve() != path.absolute() or not path.is_dir():
        raise ValueError(changed)
    remaining = None if sources is None else sources.copy()

    def visit(directory):
        for item in directory.iterdir():
            info = item.lstat()
            if item.name.casefold() == ".git":
                raise ValueError("The staged workspace contains Git metadata.")
            if stat.S_ISDIR(info.st_mode):
                visit(item)
            elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("Stage ordinary file copies without links or devices.")
            elif remaining is not None:
                text = remaining.pop(item.relative_to(path).as_posix(), None)
                if text is None or info.st_size > 65536 or item.read_bytes() != text.encode():
                    raise ValueError(changed)

    visit(path)
    if remaining:
        raise ValueError(changed)


def _remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise RuntimeError("The disposable session timed out.")
    return seconds


class _MissionExit(RuntimeError):
    """The CLI exited with an application error. The reason is still unknown."""


class MissionStopped(RuntimeError):
    """Only share fixed descriptions of confirmed terminal records with a viewer."""

    def __init__(self, task):
        state = task["status"]
        reason = "The engine stopped before producing an approved patch."
        if state == "stopped":
            reason = "The mission was stopped."
        elif state == "interrupted":
            reason = "The worker was interrupted before the mission finished."
        elif task.get("error") == "Codex timed out.":
            reason = "Codex timed out."
        elif task.get("error") in ("Codex disconnected. Run ./ratchet codex on the host.",
                                  "The model connection changed. Check the connection before resuming."):
            reason = "The connection to Codex was lost or changed."
        elif task.get("error") in ("Codex did not complete the turn. Check the host connection.",
                                  "Empty Codex reply."):
            reason = "Codex did not return a usable reply."
        super().__init__("Development command failed. " + reason)
        self.reason = reason
        self.task = task


class MissionRejected(RuntimeError):
    """Private, terminal evidence for the host. Keep model text out of the error."""

    def __init__(self, task, calls):
        super().__init__("The corrected patch did not pass review.")
        self.task = task
        self.calls = calls


class HexSession:
    """One trusted checkout, one staged workspace and a private, single-use DB."""

    def __init__(self, root: Path, workspace: Path, steps: int):
        if type(steps) is not int or not 1 <= steps <= 40:
            raise ValueError("Choose a step limit between 1 and 40.")
        self.root = root.resolve(strict=True)
        if workspace.is_symlink() or not workspace.is_dir():
            raise ValueError("Supply the dedicated staging directory.")
        self.workspace = workspace.resolve(strict=True)
        if (self.workspace in (self.root, self.root / "workspace")
                or self.workspace in self.root.parents):
            raise ValueError("Use a separate workspace of authorized copies.")
        self.steps = steps
        self.calls = 0
        self.on_mission_stop = None
        self._bridge = None
        self._temporary = None
        self._started = False
        self._ready = False
        self._used = False

    def __enter__(self):
        if self._used:
            raise RuntimeError("Open a new disposable session.")
        self._used = True
        check_stage(self.workspace)
        binary = self.root / "build/runtime/ratchet"
        if binary.is_symlink() or not binary.is_file() or not os.access(binary, os.X_OK):
            raise RuntimeError("The verified Ratchet executable is missing or unavailable.")
        self._temporary = tempfile.TemporaryDirectory(prefix="hex-session-")
        try:
            self._configure()
            self._launch()
            self._ready = True
            return self
        except BaseException:
            self.close()
            raise

    def __exit__(self, *_):
        self.close()

    def _configure(self):
        # The bridge invokes Compose in the checkout. Pin its project, file and
        # empty environment file even when the checkout has a live installation.
        self._cwd = Path(self._temporary.name).resolve()
        empty = self._cwd / "empty.env"
        empty.touch(mode=0o600)
        self._env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "TMPDIR", "LANG")
                     if k in os.environ}
        self._env.update(
            COMPOSE_FILE=str(self.root / "runtime/develop/compose.yaml"),
            COMPOSE_PROJECT_NAME="hexdev_" + secrets.token_hex(12),
            COMPOSE_DISABLE_ENV_FILE="1",
            COMPOSE_ENV_FILES=str(empty),
            HEX_UID=str(os.getuid()), HEX_GID=str(os.getgid()),
            HEX_WORKSPACE=str(self.workspace), HEX_KEY=secrets.token_hex(32),
            HEX_PG=secrets.token_hex(32), HEX_GATEWAY=secrets.token_hex(32),
        )

    def _compose(self, *args, data=b"", timeout=15):
        env = self._env
        cmd = ["docker", "compose", "--project-name", env["COMPOSE_PROJECT_NAME"],
               "--file", env["COMPOSE_FILE"], "--env-file", env["COMPOSE_ENV_FILES"], *args]
        try:
            result = subprocess.run(cmd, check=True, input=data, timeout=timeout, env=env,
                                    cwd=self._cwd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise RuntimeError("Disposable Ratchet command timed out.") from None
        except (OSError, subprocess.CalledProcessError) as error:
            if (args[-1] == "develop-mission" and isinstance(error, subprocess.CalledProcessError)
                    and error.returncode == 1):
                raise _MissionExit("Disposable Ratchet command failed (exec).") from None
            raise RuntimeError(f"Disposable Ratchet command failed ({args[0]}).") from None
        return result.stdout

    def _api(self, op, timeout=15, **fields):
        # Keep the prompt off the host command line. The shell reads exactly one
        # line of JSON as data, and passes it unchanged as the engine's argument.
        request = json.dumps(dict(op=op, **fields), ensure_ascii=False) + "\n"
        raw = self._compose("exec", "-T", "engine", "/bin/sh", "-ec",
                            'IFS= read -r request; exec /app/bin/ratchet api "$request"',
                            data=request.encode(), timeout=timeout)
        try:
            return json.loads(raw, object_pairs_hook=_unique_fields if op == "taskStatus" else None)
        except (ValueError, UnicodeError):
            raise RuntimeError("Invalid response from the disposable Ratchet engine.") from None

    def _check_bridge(self):
        if self._bridge.poll() is not None:
            raise RuntimeError("The Codex bridge ended. Check the CLI and ChatGPT sign-in.")

    def _wait(self, op, seconds, **fields):
        # Only replay readiness reads. A chat may already have reached Codex.
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if self._bridge is not None:
                self._check_bridge()
            try:
                return self._api(op, timeout=min(10, _remaining(deadline)), **fields)
            except RuntimeError:
                time.sleep(0.25)
        raise RuntimeError(f"Disposable Ratchet readiness check timed out ({op}).")

    def _launch(self):
        if self._compose("ps", "--all", "--quiet").strip():
            raise RuntimeError("The disposable project is already occupied.")
        self._started = True
        up = ("up", "-d", "--wait", "--wait-timeout", "45")
        self._compose(*up, "db", timeout=60)
        sql = ("CREATE ROLE ratchet_gateway NOINHERIT LOGIN PASSWORD "
               f"'{self._env['HEX_GATEWAY']}';\nGRANT ratchet_api TO ratchet_gateway;\n")
        self._compose("exec", "-T", "db", "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1",
                      "-U", "postgres", "ratchet", data=sql.encode())
        self._compose(*up, "dbapi", "engine", timeout=60)
        initial = self._wait("state", 30)
        if not isinstance(initial, dict) or not isinstance(initial.get("config"), dict):
            raise RuntimeError("Invalid initial engine state.")
        cfg = initial["config"]
        if (cfg.get("provider") != "offline" or cfg.get("key") is not False
                or cfg.get("model") != "" or initial.get("sessions") != []
                or initial.get("project") != "" or initial.get("plugin") is not False
                or initial.get("mcpServers") != [] or self._usage() != 0):
            raise RuntimeError("The disposable engine was not clean at startup.")
        env = self._env.copy()
        if "CODEX_HOME" in os.environ:
            env["CODEX_HOME"] = os.environ["CODEX_HOME"]
        bridge = self.root / "runtime/codex/bridge.py"
        self._bridge = subprocess.Popen(
            [sys.executable, "-I", "-B", str(bridge)], start_new_session=True,
            cwd=self._cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL)
        if self._wait("models", 60, provider="codex") != ["Codex"]:
            raise RuntimeError("Could not confirm Codex pairing.")
        if (self._api("permissions", tools=TOOLS) is not True
                or self._api("limits", steps=str(self.steps)) is not True
                or self._api("connection", provider="codex", model="", token="") is not True):
            raise RuntimeError("Could not configure the disposable engine.")
        state = self._api("state")
        cfg = state.get("config") if isinstance(state, dict) else None
        if (not isinstance(cfg, dict) or cfg.get("provider") != "codex"
                or cfg.get("model") != "Codex" or cfg.get("toolProtocol") != "json"
                or cfg.get("tools") != TOOLS or cfg.get("steps") != str(self.steps)
                or cfg.get("key") is not False or cfg.get("canPropose") is not False):
            raise RuntimeError("Could not confirm the read-only Codex configuration.")
        self._check_bridge()

    def _usage(self, timeout=15):
        stats = self._api("stats", timeout=timeout)
        usage = stats.get("usage") if isinstance(stats, dict) else None
        if (not isinstance(usage, dict) or type(usage.get("count")) is not int
                or usage.get("failed") != 0):
            raise RuntimeError("Could not confirm successful model requests.")
        return usage["count"]

    def ask(self, prompt: str, chat: str) -> str:
        """Return the unmodified assistant text. Any uncertain dispatch ends the session."""
        if not self._ready:
            raise RuntimeError("Open the disposable session first.")
        if not isinstance(chat, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", chat):
            raise ValueError("Invalid chat identifier.")
        if (not isinstance(prompt, str) or not prompt.strip() or prompt.startswith("/")
                or len(prompt.encode()) > 16384):
            raise ValueError("Supply a chat message up to 16 KiB without a slash command.")
        deadline = time.monotonic() + ASK_SECONDS
        try:
            self._check_bridge()
            answer = self._api("chat", id=chat, input=prompt, intent="chat", access="read",
                               timeout=_remaining(deadline))
            count = self._usage(timeout=min(15, _remaining(deadline)))
            self._check_bridge()
            if (not isinstance(answer, str) or not answer.strip()
                    or not 1 <= count - self.calls <= self.steps):
                raise RuntimeError("Unconfirmed assistant response or unexpected request count.")
            self.calls = count
            return answer
        except BaseException:
            self.close()
            raise

    def _terminal_error(self, prompt, focused=False):
        # A nonzero exit alone proves nothing. Read the one-shot database
        # before teardown and preserve the original error on any uncertainty.
        try:
            self._check_bridge()
            task = self._api("taskStatus", timeout=5)
            if (not isinstance(task, dict) or task.get("id") != "mission" or task.get("prompt") != prompt
                    or (focused and any(type(task.get(k)) is not int or task[k] != v
                                        for k, v in profile(True).items()))
                    or (not focused and task.get("phases") == 1)
                    or not valid_worker_calls(task)):
                return None
            if (task.get("status") == "failed" and task.get("reviewState") == "rejected"
                    and task.get("repairs") == 1):
                calls = self._usage(timeout=5)
                self._check_bridge()
                if calls == task["callsUsed"]:
                    return MissionRejected(task, calls)
            elif (task.get("status") in ("failed", "stopped", "interrupted")
                  and task.get("reviewState") in ("requested", "checking", "repairing")
                  and task.get("phases") == (1 if focused else 4) and type(task.get("completed")) is int
                  and 0 <= task["completed"] < task["phases"] and isinstance(task.get("runId"), str)
                  and re.fullmatch(r"[a-f0-9]{32}", task["runId"])):
                return MissionStopped(task)
        except (OSError, RuntimeError, ValueError, RecursionError):
            pass
        return None

    def mission(self, prompt: str, *, focused=False) -> dict:
        """Run one reviewed mission and preserve the engine's reports in order."""
        if not self._ready or self.steps != 4 or self.calls:
            raise RuntimeError("A mission requires a fresh session with a four-step limit.")
        if not _text(prompt, 8192):
            raise ValueError("Supply a mission prompt of up to 8 KiB.")
        # Older engines reject unknown fields before dispatching any model call.
        fields = {"prompt": prompt, "checkEdits": 1}
        if focused:
            fields["focused"] = 1
        request = json.dumps(fields, ensure_ascii=False) + "\n"
        # Consume this session before dispatch. A lost response cannot tell us
        # how many calls were made or which reports reached the database.
        self._ready = False
        try:
            self._check_bridge()
            try:
                raw = self._compose("exec", "-T", "engine", "/app/bin/ratchet", "develop-mission",
                                    data=request.encode(), timeout=MISSION_SECONDS)
            except _MissionExit:
                failure = self._terminal_error(prompt, focused)
                if failure is not None:
                    # The disposable database disappears on close. A viewer
                    # failure must never replace a confirmed mission failure.
                    if self.on_mission_stop is not None:
                        try:
                            self.on_mission_stop(failure.task)
                        except Exception:
                            pass
                    raise failure from None
                raise
            calls = self._usage()
            self._check_bridge()
            receipt = mission_receipt(raw, prompt, calls, focused=focused)
            self.calls = calls
            return receipt
        except BaseException:
            self.close()
            raise

    def _stop_bridge(self):
        child = self._bridge
        if child is None or child.poll() is not None:
            return
        try:
            child.send_signal(signal.SIGINT)
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.wait(timeout=3)

    def close(self):
        self._ready = False
        if self._temporary is None:
            return
        try:
            try:
                self._stop_bridge()
            finally:
                if self._started:
                    self._compose("down", "--volumes", "--timeout", "2", timeout=30)
        finally:
            self._temporary.cleanup()
            self._temporary = None

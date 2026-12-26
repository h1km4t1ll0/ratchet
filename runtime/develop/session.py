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


TOOLS = "list,read,search"
ASK_SECONDS = 600


def _check_stage(path: Path):
    """Only independent copies belong in the read-only workspace."""
    for item in path.iterdir():
        info = item.lstat()
        if item.name.casefold() == ".git":
            raise ValueError("The staged workspace contains Git metadata.")
        if stat.S_ISDIR(info.st_mode):
            _check_stage(item)
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Stage ordinary file copies without links or devices.")


def _remaining(deadline):
    seconds = deadline - time.monotonic()
    if seconds <= 0:
        raise RuntimeError("The disposable session timed out.")
    return seconds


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
        self._bridge = None
        self._temporary = None
        self._started = False
        self._ready = False
        self._used = False

    def __enter__(self):
        if self._used:
            raise RuntimeError("Open a new disposable session.")
        self._used = True
        _check_stage(self.workspace)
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
        except (OSError, subprocess.CalledProcessError):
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
            return json.loads(raw)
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

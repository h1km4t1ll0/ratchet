"""Private host-to-container bootstrap and clean shutdown for a dedicated profile."""

import base64
import getpass
import hashlib
import hmac
import json
import os
import re
import subprocess
import warnings


_LIMIT = 16 * 1024 * 1024
_FAILURE = "Profile save failed. No new session was accepted."


def local_docker():
    # A Docker context can target SSH or TCP. Resolve it before requesting a
    # passphrase and pin one local Unix socket throughout this pairing.
    error = "Browser profiles require a local Docker Unix socket."
    endpoint = os.environ.get("DOCKER_HOST")
    if os.environ.get("DOCKER_CONTEXT") or not endpoint:
        try:
            endpoint = subprocess.check_output(
                ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
                stderr=subprocess.DEVNULL, text=True, timeout=8,
            ).removesuffix("\n")
        except (OSError, UnicodeError, subprocess.SubprocessError):
            raise ValueError(error) from None
    if not re.fullmatch(r"unix:///[^/?#\s][^?#\x00-\x1f\x7f]*", endpoint):
        raise ValueError(error)
    return endpoint


def _passphrase(prompt):
    # getpass normally warns and falls back to echoing input. Refuse that fallback.
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            text = getpass.getpass(prompt)
        except (getpass.GetPassWarning, EOFError, OSError):
            raise ValueError("A private terminal with hidden input is required.") from None
    if not 12 <= len(text.strip()) <= len(text) <= 1024:
        raise ValueError("Use a separate profile passphrase of 12 to 1024 characters.")
    try:
        return text.encode("utf-8")
    except UnicodeError:
        raise ValueError("Invalid passphrase encoding.") from None


class ProfileSession:
    def __init__(self, vault):
        self.vault = vault
        self._start = None
        self._active = False

    def unlock(self):
        if self._start is not None or self._active:
            raise ValueError("Profile already in use.")
        record = self.vault.read()
        if record is None:
            secret = _passphrase("Create a profile passphrase (12+ characters, no recovery): ")
            if not hmac.compare_digest(secret, _passphrase("Confirm the new profile passphrase: ")):
                raise ValueError("Profile passphrases did not match.")
            self.salt = os.urandom(16)
            sealed = b""
        else:
            secret = _passphrase("Unlock this Ratchet browser profile: ")
            self.salt, sealed = record[:16], record[16:]
        try:
            key = hashlib.scrypt(secret, salt=self.salt, n=2**17, r=8, p=1, maxmem=192 * 1024**2, dklen=32)
        except (AttributeError, ValueError, MemoryError):
            raise ValueError("Profiles require Python with scrypt support and 128 MiB of free memory.") from None
        # The passphrase stays on this host. Only this one profile key goes to
        # the adapter, before Chromium or the Ratchet broker starts.
        self._start = dict(profile="start", scope=self.vault.scope, key=base64.b64encode(key).decode("ascii"),
                           sealed=base64.b64encode(sealed).decode("ascii"))

    def start(self, adapter):
        if self._start is None:
            raise ValueError("Profile is locked.")
        self.vault.check()
        try:
            adapter.stdin.write(json.dumps(self._start) + "\n")
            adapter.stdin.flush()
        finally:
            self._start = None
        self._active = True

    def finish(self, adapter):
        if not self._active:
            raise ValueError("Profile is not running.")
        self._active = False
        self.vault.check()
        adapter.stdin.write('{"profile":"save-exit"}\n')
        adapter.stdin.close()
        # This final reply has a different shape and size limit from browser
        # actions. It must never enter BrowserControl or the broker.
        line = adapter.stdout.readline(4 * ((_LIMIT + 2) // 3) + 32)
        try:
            # Reject duplicate fields rather than silently accepting the last one.
            result = json.loads(line, object_pairs_hook=lambda pairs: dict(pairs) if len(pairs) == 1 else None)
            if (not line.endswith("\n") or type(result) is not dict or set(result) != {"sealed"}
                    or not isinstance(result["sealed"], str)):
                raise ValueError()
            sealed = base64.b64decode(result["sealed"], validate=True)
            if (not 28 < len(sealed) <= _LIMIT
                    or base64.b64encode(sealed).decode("ascii") != result["sealed"]):
                raise ValueError()
        except (ValueError, RecursionError):
            raise ValueError(_FAILURE) from None
        if adapter.wait(timeout=10) != 0 or adapter.stdout.read(1):
            raise ValueError(_FAILURE)
        self.vault.save(self.salt + sealed)

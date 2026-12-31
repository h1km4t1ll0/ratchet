"""Opt-in offline acceptance with real host storage, adapter and test Chromium."""

import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "runtime/computer"))
from browser_control import BrowserControl
from browser_session import ProfileSession
from browser_vault import ProfileVault


ORIGIN = "https://fixture.invalid"


def prepare(root):
    for name in ("browser", "browser-network", "browser-agent", "browser-profile", "browser-capsule"):
        shutil.copyfile(ROOT / "runtime/computer" / (name + ".mjs"), root / (name + ".mjs"))
    engine = (ROOT / "tests/computer-profile-engine.mjs").as_uri()
    for package, source in (
        ("@sparticuz/chromium", "export default { executablePath: async () => undefined }"),
        ("playwright-core", "export { chromium } from " + json.dumps(engine)),
    ):
        folder = root / "node_modules" / package
        folder.mkdir(parents=True)
        (folder / "package.json").write_text('{"type":"module","exports":"./index.js"}')
        (folder / "index.js").write_text(source)


def vault(root):
    return ProfileVault(root / "vault", "blue", ORIGIN, "work")


def exercise(root, phrase, expected, action=None):
    with vault(root) as storage:
        session = ProfileSession(storage)
        with patch("getpass.getpass", return_value=phrase):
            session.unlock()
        env = {k: os.environ[k] for k in ("PATH", "NODE_PATH", "RATCHET_TEST_CHROME") if k in os.environ}
        env.update(HOME=str(root), TMPDIR=str(root))
        with subprocess.Popen(["node", "browser.mjs", ORIGIN, "192.0.2.1", "--profile"], cwd=root,
                              env=env, text=True, bufsize=1, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE) as child:
            try:
                session.start(child)
                hello = child.stdout.readline()
                if expected is None:
                    assert not hello and child.wait(timeout=10) == 1 and not child.stderr.read()
                    return
                assert hello.strip() == "ready"

                def request(message):
                    child.stdin.write(json.dumps(message) + "\n")
                    return json.loads(child.stdout.readline())

                output = []
                control = BrowserControl(request, True, output.append, profile="work · blue · " + ORIGIN)
                assert control.agent({"input": "inspect"}) == {"text": "@handoff"}
                control.terminal("inspect")
                control.terminal("open " + ORIGIN + "/")

                def verify(state):
                    for _ in range(10):
                        if state in output[-1]:
                            return
                        time.sleep(0.05)
                        control.terminal("inspect")
                    raise AssertionError("Unexpected visible sign-in state")

                verify(expected)
                if action:
                    ref = re.search(r'(@e\d+) button "' + action + '"', output[-1])[1]
                    control.terminal("click " + ref)
                    verify("Signed in" if action == "Sign in" else "Signed out")
                    control.terminal("/save-exit")
                    assert control.terminal("/confirm save-exit") == "save-exit"
                    session.finish(child)
                    assert storage.read() and phrase.encode() not in storage.read()
                assert control.paused
                child.stdin.close()
                assert child.wait(timeout=12) == 0 and not child.stderr.read()
            finally:
                if child.poll() is None:
                    child.kill()
    assert not list(root.glob("ratchet-profile-*"))


if __name__ == "__main__":
    (ROOT / "build").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / "build") as directory:
        root = Path(directory)
        prepare(root)
        phrase = secrets.token_urlsafe(24)
        exercise(root, phrase, "Signed out", "Sign in")
        exercise(root, secrets.token_urlsafe(24), None)
        exercise(root, phrase, "Signed in", "Sign out")
        exercise(root, phrase, "Signed out", "Sign in")
        with vault(root) as storage:
            assert storage.forget() and storage.read() is None
        exercise(root, secrets.token_urlsafe(24), "Signed out")
    print("PASS  Host vault and Chromium adapter save, deny wrong passphrase, resume, sign out and forget")

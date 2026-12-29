"""Fixed, offline checks for an isolated source tree. No commands come from Hex."""

import os
from pathlib import Path
import secrets
import signal
import stat
import subprocess
import tempfile
from threading import Event, Thread
import time


_PROOF_LABEL = "org.ratchet.proof"
_PROOF_STEPS = ("gate", "theorem", "verdict")
_STEPS = {
    "setup": "Proof kit setup",
    "interface": "Interface export",
    "proof": "Engine proof and verdict",
    "tests": "Offline engine tests",
}


INTERFACE = """
core="--interface /proof/core.rti --codegen-interface /proof/core.rtc"
/rattle interface --crate-name gate --output gate.rti --codegen-output gate.rtc \
    --library-crates core $core /gate/src/lib.rt
/rattle interface --crate-name ratchet --output ratchet.rti --codegen-output ratchet.rtc \
    --library-crates core,os,access,heap,global,alloc,std $core \
    --interface /proof/std.rti --codegen-interface /proof/std.rtc \
    --interface gate.rti --codegen-interface gate.rtc /src/main.rt
test -s ratchet.rti && test -s ratchet.rtc
"""


class ProofMemoryError(RuntimeError):
    """Docker confirmed an out-of-memory event for this failed engine proof."""


def _proof_markers(work):
    """Return the identity of each marker in the uninterrupted prefix, or None on uncertainty."""
    markers = []
    try:
        if work.is_symlink():
            return None
        # New markers can arrive during a scan. Check the latest step first
        # so a normal transition cannot produce an apparent gap.
        for step in reversed(_PROOF_STEPS):
            try:
                info = (work / f".proof-{step}").lstat()
            except FileNotFoundError:
                if markers:
                    return None
                continue
            if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
                    or info.st_uid != os.getuid() or info.st_nlink != 1 or info.st_size != 0
                    or (markers and info.st_mtime_ns >= markers[-1][1])):
                return None
            markers.append((info.st_ino, info.st_mtime_ns))
    except OSError:
        return None
    return markers[::-1]


def _wait_proof(child, timeout, work, on_stage):
    """Observe starts only. The existing child wait decides success, failure and timeout."""
    done = Event()

    def observe():
        seen = []
        while len(seen) < len(_PROOF_STEPS) and not done.wait(0.25):
            markers = _proof_markers(work)
            if markers is None or markers[:len(seen)] != seen:
                return
            for step in _PROOF_STEPS[len(seen):len(markers)]:
                if done.is_set():
                    return
                try:
                    on_stage(step)
                except Exception:
                    return  # A display failure cannot change the verification result.
            seen = markers

    observer = Thread(target=observe, daemon=True)
    try:
        try:
            observer.start()
        except RuntimeError:
            pass  # The proof still runs if a thread cannot be started.
        return child.wait(timeout=timeout)
    finally:
        done.set()
        if observer.ident is not None:
            observer.join()


def _proof_oom(root, env, since, nonce):
    # --rm can remove the container before the client exits. Query only the
    # bounded event history for this proof, without copying events into the log.
    # A relative zero-second end can truncate the current second and miss
    # a kill immediately before exit. Supply an absolute fractional time.
    command = [
        "docker", "events", "--since", str(since), "--until", f"{time.time():.6f}",
        "--filter", "type=container", "--filter", "event=oom", "--filter", f"label={_PROOF_LABEL}={nonce}",
        "--format", '{{ index .Actor.Attributes "' + _PROOF_LABEL + '" }}',
    ]
    try:
        events = subprocess.run(command, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return False
    return events.returncode == 0 and events.stdout == (nonce + "\n").encode()


def _cancel(child):
    if child.returncode is not None:
        return
    # Give attached Docker clients time to forward TERM. Keep the session
    # leader unreaped until after KILL so its group ID cannot be reused.
    try:
        os.killpg(child.pid, signal.SIGTERM)
        try:
            time.sleep(2)
        finally:
            os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except PermissionError:
        # macOS can return EPERM for a group left with only an exited child.
        # Preserve the original cancellation only after confirming its exit.
        if child.poll() is None:
            raise
    finally:
        child.wait(timeout=5)


def verify(root: Path, checkout: Path, run: Path, mode: str, *, on_stage=None):
    if mode not in ("interface", "full"):
        raise ValueError("Choose interface or full verification.")
    env = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "TMPDIR", "LANG") if k in os.environ}
    with (run / "checks.log").open("xb") as log, tempfile.TemporaryDirectory(dir=run) as tmp:
        def check(stage, argv, timeout, *, proof_id=None):
            if on_stage is not None:
                on_stage(stage)
            try:
                watch = proof_id and on_stage is not None and _proof_markers(work) == []
                since = int(time.time()) if proof_id else None
                child = subprocess.Popen(argv, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                         stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
                try:
                    if watch:
                        status = _wait_proof(child, timeout, work, on_stage)
                    else:
                        status = child.wait(timeout=timeout)
                except BaseException:
                    _cancel(child)
                    raise
                if status:
                    if proof_id and _proof_oom(root, env, since, proof_id):
                        raise ProofMemoryError("Docker ran out of memory during the engine proof. "
                                               "Increase Docker memory before retrying verification.")
                    raise subprocess.CalledProcessError(status, argv)
            except (OSError, subprocess.SubprocessError) as error:
                reason = "timed out" if isinstance(error, subprocess.TimeoutExpired) else "failed"
                raise RuntimeError(f"{_STEPS[stage]} {reason}. Inspect checks.log in the run directory.") from None

        # Use the host checkout's pinned toolchain and harness. The candidate
        # only supplies inputs mounted read-only inside the compiler container.
        check("setup", ["scripts/proof-kit"], 900)
        work = Path(tmp)
        command = [
            "docker", "run", "--rm", "--init", "--platform", "linux/amd64", "--network", "none",
            "--read-only", "--security-opt=no-new-privileges", "--cap-drop=ALL",
            "--pids-limit", "128", "--user", f"{os.getuid()}:{os.getgid()}",
            "-v", f"{root}/.toolchain/rattle:/rattle:ro", "-v", f"{root}/build/proofkit:/proof:ro",
            "-v", f"{checkout}/gate:/gate:ro", "-v", f"{checkout}/src:/src:ro", "-w", "/work",
        ]
        # Bound the container independently in case the daemon loses the client.
        image = ["ubuntu:24.04", "timeout", "--kill-after=5s"]
        if mode == "interface":
            check("interface", command + ["--memory=720m", "--tmpfs", "/work:rw,size=80m,mode=1777",
                                          *image, "170s", "sh", "-ec", INTERFACE], 180)
            return
        proof_id = secrets.token_hex(16)
        check("proof", command + ["--label", f"{_PROOF_LABEL}={proof_id}",
                                  "-v", f"{root}/scripts/verify-engine:/verify:ro", "-v", f"{work}:/work",
                                  *image, "2690s", "sh", "/verify"], 2700, proof_id=proof_id)
        engine = work / "ratchet"
        if engine.is_symlink() or not engine.is_file() or not os.access(engine, os.X_OK):
            raise RuntimeError("The verdict did not produce an executable. Inspect checks.log in the run directory.")
        check("tests", ["sh", "tests/offline-engine.sh", "--engine", str(engine)], 1200)

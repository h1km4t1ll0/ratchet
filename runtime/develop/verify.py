"""Fixed, offline checks for an isolated source tree. No commands come from Hex."""

import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time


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
        def check(stage, argv, timeout):
            if on_stage is not None:
                on_stage(stage)
            try:
                child = subprocess.Popen(argv, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                         stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
                try:
                    status = child.wait(timeout=timeout)
                except BaseException:
                    _cancel(child)
                    raise
                if status:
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
        check("proof", command + ["-v", f"{root}/scripts/verify-engine:/verify:ro", "-v", f"{work}:/work",
                                  *image, "2690s", "sh", "/verify"], 2700)
        engine = work / "ratchet"
        if engine.is_symlink() or not engine.is_file() or not os.access(engine, os.X_OK):
            raise RuntimeError("The verdict did not produce an executable. Inspect checks.log in the run directory.")
        check("tests", ["sh", "tests/offline-engine.sh", "--engine", str(engine)], 1200)

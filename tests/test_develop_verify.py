"""Verify the contributor check sequence with fake compiler and test processes."""

import importlib.util
import os
from pathlib import Path
import secrets
import signal
import subprocess
import tempfile
from threading import Event, current_thread
import time
import unittest
from unittest.mock import Mock, call, patch


MODULE = Path(__file__).resolve().parents[1] / "runtime/develop/verify.py"
spec = importlib.util.spec_from_file_location("develop_verify", MODULE)
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)

NONCE = "e9" * 16
LABEL = "org.ratchet.proof=" + NONCE
EVENT = (NONCE + "\n").encode()


class Verification(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve() / "trusted host"
        self.run_dir = self.root / "build/develop/check"
        self.checkout = self.run_dir / "candidate $(false)"
        self.checkout.mkdir(parents=True)
        self.log = self.run_dir / "checks.log"
        self.live = self.root / "build/runtime/ratchet"
        self.live.parent.mkdir()
        self.live.write_bytes(b"existing engine")
        self.live.chmod(0o700)
        self.commands = []
        self.output = None
        self.artifact = "executable"
        self.failure = None
        self.during_proof = None
        self.children = []
        self.spawn = self.mock(verifier.subprocess, "Popen", side_effect=self.invoke)
        self.events = self.mock(verifier.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b""))
        self.random_label = self.mock(secrets, "token_hex", return_value=NONCE)
        self.kill = self.mock(verifier.os, "killpg")
        self.pause = self.mock(time, "sleep")

    def mock(self, module, name, **kwargs):
        stub = patch.object(module, name, **kwargs)
        self.addCleanup(stub.stop)
        return stub.start()

    def verify(self, mode="full", **options):
        with patch.dict(os.environ, {"RATCHET_KEY": "private", "DOCKER_HOST": "remote",
                                     "CODEX_HOME": "private", "PYTHONPATH": "untrusted"}):
            verifier.verify(self.root, self.checkout, self.run_dir, mode, **options)

    def invoke(self, argv, *, cwd, env, stdin, stdout, stderr, start_new_session):
        self.assertEqual(cwd, self.root)
        self.assertLessEqual(set(env), {"PATH", "HOME", "USER", "TMPDIR", "LANG"})
        self.assertEqual(stdin, subprocess.DEVNULL)
        self.assertEqual(Path(stdout.name), self.log)
        self.assertEqual(stderr, subprocess.STDOUT)
        self.assertIs(start_new_session, True)
        stage = len(self.commands) + 1
        error = self.failure[1] if self.failure and self.failure[0] == stage else None
        stdout.write(f"step {stage}\n".encode())
        if isinstance(error, OSError):
            raise error
        child = Mock(pid=7200 + stage, returncode=None)
        self.children.append(child)

        def wait(*, timeout):
            if child.wait.call_count == 1:
                self.commands.append((argv, timeout))
                if argv[-1] == "/verify" and self.during_proof:
                    self.during_proof(self.output.parent)
                if isinstance(error, subprocess.CalledProcessError):
                    child.returncode = error.returncode
                    return child.returncode
                if error:
                    raise error
            child.returncode = 0
            return 0

        child.wait.side_effect = wait
        if argv[-1] == "/verify":
            mount, = [a for a in argv if a.endswith(":/work")]
            work = Path(mount[:-len(":/work")])
            self.assertEqual(work.parent, self.run_dir)
            self.assertEqual(list(work.iterdir()), [])
            self.output = work / "ratchet"
            if self.artifact == "symlink":
                self.output.symlink_to(self.live)
            elif self.artifact == "directory":
                self.output.mkdir()
            elif self.artifact != "missing":
                self.output.write_bytes(b"candidate verdict")
                self.output.chmod(0o700 if self.artifact == "executable" else 0o600)
        if argv[0] == "sh":
            self.assertEqual(Path(argv[-1]).read_bytes(), b"candidate verdict")
        return child

    def docker(self):
        return [
            "docker", "run", "--rm", "--init", "--platform", "linux/amd64", "--network", "none",
            "--read-only", "--security-opt=no-new-privileges", "--cap-drop=ALL",
            "--pids-limit", "128", "--user", f"{os.getuid()}:{os.getgid()}",
            "-v", f"{self.root}/.toolchain/rattle:/rattle:ro",
            "-v", f"{self.root}/build/proofkit:/proof:ro",
            "-v", f"{self.checkout}/gate:/gate:ro", "-v", f"{self.checkout}/src:/src:ro",
            "-w", "/work",
        ]

    def test_invalid_mode_or_existing_log_stops_before_any_command(self):
        on_stage = Mock()
        with self.assertRaises(ValueError):
            self.verify("full; other", on_stage=on_stage)
        self.assertFalse(self.log.exists())
        self.log.write_bytes(b"previous run")
        with self.assertRaises(FileExistsError):
            self.verify(on_stage=on_stage)
        self.assertEqual(self.log.read_bytes(), b"previous run")
        self.assertEqual(self.commands, [])
        on_stage.assert_not_called()

    def test_stages_are_announced_just_before_each_command(self):
        for mode, expected in (("interface", ["setup", "interface"]), ("full", ["setup", "proof", "tests"])):
            with self.subTest(mode=mode):
                stages = []

                def observe(stage):
                    self.assertEqual(self.spawn.call_count, len(stages))
                    stages.append(stage)

                self.verify(mode, on_stage=observe)
                self.assertEqual(stages, expected)
                self.assertEqual(self.spawn.call_count, len(stages))
                self.events.assert_not_called()
                self.spawn.reset_mock()
                self.log.unlink()
                self.commands.clear()

    def test_no_tests_without_a_new_regular_executable(self):
        for variant in ("missing", "symlink", "directory", "nonexecutable"):
            with self.subTest(variant=variant):
                self.artifact = variant
                stages = []
                with self.assertRaisesRegex(RuntimeError, r"verdict.*executable.*checks\.log"):
                    self.verify(on_stage=stages.append)
                self.assertEqual(stages, ["setup", "proof"])
                self.assertEqual(len(self.commands), 2)
                self.assertFalse(self.output.parent.exists())
                self.events.assert_not_called()
                self.log.unlink()
                self.commands.clear()

    def test_trusted_script_marks_starts_in_order_without_changing_proof_commands(self):
        script = (MODULE.parents[2] / "scripts/verify-engine").read_text()
        self.assertIn("umask 077", script)
        self.assertIn("set -C", script)
        self.assertEqual(script.count("mark /work/.proof-"), 3)
        for name, command in (("gate", "interface --crate-name gate"), ("theorem", "theorem --crate-name ratchet"),
                              ("verdict", "verdict --crate-name ratchet")):
            self.assertIn(f"mark /work/.proof-{name} 2>/dev/null || :\n/rattle {command}", script)

    def test_only_ordered_private_markers_advance_the_live_proof(self):
        stages, observers = [], []
        seen = {name: Event() for name in ("gate", "theorem", "verdict")}

        def observe(name):
            stages.append(name)
            if name in seen:
                observers.append(current_thread())
                seen[name].set()
            elif name == "tests":
                self.assertFalse(any(t.is_alive() for t in observers))

        def milestones(work):
            for name in seen:
                (work / f".proof-{name}").touch(mode=0o600)
                self.assertTrue(seen[name].wait(2), name)

        self.during_proof = milestones
        self.verify(on_stage=observe)
        self.assertEqual(stages, ["setup", "proof", "gate", "theorem", "verdict", "tests"])
        self.assertEqual(len(set(observers)), 1)
        self.children[1].wait.assert_called_once_with(timeout=2700)
        self.assertFalse(self.output.parent.exists())

    def test_invalid_missing_linked_and_out_of_order_markers_fail_closed(self):
        work = self.run_dir
        gate, theorem, verdict = (work / f".proof-{s}" for s in ("gate", "theorem", "verdict"))
        self.assertEqual(verifier._proof_markers(work), [])
        gate.write_text("not a marker")
        gate.chmod(0o600)
        self.assertIsNone(verifier._proof_markers(work))
        gate.write_bytes(b"")
        gate.chmod(0o644)
        self.assertIsNone(verifier._proof_markers(work))
        gate.chmod(0o600)
        self.assertEqual(len(verifier._proof_markers(work)), 1)
        theorem.symlink_to(gate)
        self.assertIsNone(verifier._proof_markers(work))
        theorem.unlink()
        os.link(gate, theorem)
        self.assertIsNone(verifier._proof_markers(work))
        theorem.unlink()
        theorem.mkdir()
        self.assertIsNone(verifier._proof_markers(work))
        theorem.rmdir()
        verdict.touch(mode=0o600)
        self.assertIsNone(verifier._proof_markers(work))
        theorem.touch(mode=0o600)
        os.utime(theorem, (1, 1))
        self.assertIsNone(verifier._proof_markers(work))

    def test_no_observer_without_a_fresh_watched_proof(self):
        with patch.object(verifier, "Thread") as thread, patch.object(verifier, "_proof_markers", return_value=[1]):
            self.verify(on_stage=Mock())
            thread.assert_not_called()
        self.log.unlink()
        self.commands.clear()
        with patch.object(verifier, "Thread") as thread:
            self.verify()
            thread.assert_not_called()

    def test_observer_joins_before_cancellation_and_cannot_report_later_steps(self):
        for error in (KeyboardInterrupt(), subprocess.TimeoutExpired(["proof"], 2700)):
            stages, observers = [], []
            started = Event()

            def observe(stage):
                stages.append(stage)
                if stage == "gate":
                    observers.append(current_thread())
                    started.set()

            def during(work):
                (work / ".proof-gate").touch(mode=0o600)
                self.assertTrue(started.wait(2))

            def cancelled(pid, sig):
                self.assertFalse(observers[0].is_alive())
                (self.output.parent / ".proof-theorem").touch(mode=0o600)

            self.during_proof = during
            self.failure = (2, error)
            self.kill.side_effect = cancelled
            with self.assertRaises(KeyboardInterrupt if isinstance(error, KeyboardInterrupt) else RuntimeError):
                self.verify(on_stage=observe)
            self.assertEqual(stages, ["setup", "proof", "gate"])
            self.assertEqual(self.children[-1].wait.call_args_list, [call(timeout=2700), call(timeout=5)])
            self.assertEqual(self.kill.call_count, 2)
            self.assertFalse(self.output.parent.exists())
            self.kill.reset_mock()
            self.log.unlink()
            self.commands.clear()

    def test_failure_stops_immediately_even_if_a_binary_was_written(self):
        cases = [
            (["setup"], OSError("private setup detail"), "Proof kit setup failed"),
            (["setup", "interface"], subprocess.CalledProcessError(1, ["private"]), "Interface export failed"),
            (["setup", "proof"], subprocess.CalledProcessError(137, ["private"]), "Engine proof and verdict failed"),
            (["setup", "proof"], subprocess.TimeoutExpired(["private"], 2700), "Engine proof and verdict timed out"),
            (["setup", "proof", "tests"], subprocess.CalledProcessError(1, ["private"]), "Offline engine tests failed"),
        ]
        for expected, error, message in cases:
            with self.subTest(stage=expected[-1], error=error):
                stage = len(expected)
                self.failure = (stage, error)
                stages = []
                with self.assertRaises(RuntimeError) as failure:
                    self.verify("interface" if "interface" in expected else "full", on_stage=stages.append)
                self.assertEqual(str(failure.exception), message + ". Inspect checks.log in the run directory.")
                self.assertIs(type(failure.exception), RuntimeError)
                self.assertEqual(self.events.call_count, int(expected[-1] == "proof" and
                                                            isinstance(error, subprocess.CalledProcessError)))
                self.events.reset_mock()
                self.assertEqual(stages, expected)
                self.assertEqual(self.spawn.call_count, stage)
                self.spawn.reset_mock()
                self.assertEqual(self.log.read_text().splitlines()[-1], f"step {stage}")
                if self.output:
                    self.assertFalse(self.output.parent.exists())
                self.log.unlink()
                self.commands.clear()

    def test_only_a_matching_docker_event_confirms_a_proof_memory_failure(self):
        self.failure = (2, subprocess.CalledProcessError(1, ["proof"]))
        self.events.return_value = subprocess.CompletedProcess([], 0, EVENT)
        stages = []
        with patch.object(time, "time", return_value=1729201112.98), self.assertRaises(RuntimeError) as error:
            self.verify(on_stage=stages.append)
        self.assertIs(type(error.exception), verifier.ProofMemoryError)
        self.assertIn("Docker", str(error.exception))
        self.assertIn("memory", str(error.exception))
        self.assertNotIn(NONCE, str(error.exception))
        self.assertEqual(stages, ["setup", "proof"])
        self.assertEqual(self.spawn.call_count, 2)
        self.random_label.assert_called_once_with(16)
        self.assertIn(LABEL, self.commands[-1][0])
        self.events.assert_called_once()
        argv, = self.events.call_args.args
        self.assertEqual(argv, [
            "docker", "events", "--since", "1729201112", "--until", "1729201112.980000",
            "--filter", "type=container", "--filter", "event=oom", "--filter", "label=" + LABEL,
            "--format", '{{ index .Actor.Attributes "org.ratchet.proof" }}',
        ])
        options = self.events.call_args.kwargs
        self.assertEqual(options["cwd"], self.root)
        self.assertEqual(options["env"], self.spawn.call_args.kwargs["env"])
        self.assertEqual(options["stdin"], subprocess.DEVNULL)
        self.assertEqual(options["stdout"], subprocess.PIPE)
        self.assertEqual(options["stderr"], subprocess.DEVNULL)
        self.assertTrue(0 < options["timeout"] <= 5)
        self.assertFalse(options.get("shell"))
        self.assertEqual(self.log.read_bytes(), b"step 1\nstep 2\n")
        self.assertFalse(self.output.parent.exists())
        self.kill.assert_not_called()

    def test_another_proof_cannot_reuse_a_previous_memory_event(self):
        self.random_label.side_effect = [NONCE, "c1" * 16]
        self.failure = (2, subprocess.CalledProcessError(137, ["proof"]))
        self.events.return_value = subprocess.CompletedProcess([], 0, EVENT)
        for expected in (verifier.ProofMemoryError, RuntimeError):
            with self.assertRaises(RuntimeError) as error:
                self.verify()
            self.assertIs(type(error.exception), expected)
            self.assertFalse(self.output.parent.exists())
            self.log.unlink()
            self.commands.clear()
        self.assertEqual(self.events.call_count, 2)
        self.assertIn("label=" + LABEL, self.events.call_args_list[0].args[0])
        self.assertIn("label=org.ratchet.proof=" + "c1" * 16, self.events.call_args_list[1].args[0])

    def test_exit_137_with_missing_or_ambiguous_evidence_stays_a_generic_proof_failure(self):
        self.failure = (2, subprocess.CalledProcessError(137, ["private"]))
        for result in (b"", b"oom\n", b"killed, out of memory\n", EVENT.strip(), EVENT + b"\n",
                       EVENT + b"private\n", b"private " + EVENT, b"\xff\n",
                       subprocess.CompletedProcess([], 1, EVENT), OSError("private error"),
                       subprocess.TimeoutExpired(["private"], 5, output=EVENT)):
            with self.subTest(result=result):
                self.events.side_effect = result if isinstance(result, BaseException) else None
                self.events.return_value = subprocess.CompletedProcess([], 0, result) if isinstance(result, bytes) else result
                with self.assertRaises(RuntimeError) as error:
                    self.verify()
                self.assertIs(type(error.exception), RuntimeError)
                self.assertEqual(str(error.exception), "Engine proof and verdict failed. Inspect checks.log in the run directory.")
                self.assertEqual(self.log.read_bytes(), b"step 1\nstep 2\n")
                self.assertFalse(self.output.parent.exists())
                self.assertEqual(len(self.commands), 2)
                self.events.assert_called_once()
                self.events.reset_mock()
                self.log.unlink()
                self.commands.clear()

    def test_interruption_reaps_only_the_current_process_group(self):
        for stage in (1, 2, 3):
            with self.subTest(stage=stage):
                self.failure = (stage, KeyboardInterrupt())
                stages = []
                with self.assertRaises(KeyboardInterrupt):
                    self.verify(on_stage=stages.append)
                self.assertEqual(stages, ["setup", "proof", "tests"][:stage])
                self.assertEqual(len(self.commands), stage)
                self.events.assert_not_called()
                active = self.children[-1]
                self.assertEqual(self.kill.call_args_list, [
                    call(active.pid, signal.SIGTERM), call(active.pid, signal.SIGKILL),
                ])
                self.pause.assert_called_once_with(2)
                self.assertEqual(active.wait.call_args_list[-1], call(timeout=5))
                self.kill.reset_mock()
                self.pause.reset_mock()
                self.log.unlink()
                self.commands.clear()

    def test_compiler_timeout_reaps_the_group_before_removing_the_workdir(self):
        self.failure = (2, subprocess.TimeoutExpired(["proof"], 2700))
        self.kill.side_effect = lambda *_: self.assertTrue(self.output.is_file())
        with self.assertRaisesRegex(RuntimeError, "checks.log"):
            self.verify()
        active = self.children[-1]
        self.assertEqual(active.wait.call_args_list, [call(timeout=2700), call(timeout=5)])
        self.assertEqual(self.kill.call_args_list, [
            call(active.pid, signal.SIGTERM), call(active.pid, signal.SIGKILL),
        ])
        self.assertFalse(self.output.parent.exists())

    def test_disappearing_process_group_preserves_the_original_interrupt(self):
        self.failure = (2, KeyboardInterrupt())
        self.kill.side_effect = ProcessLookupError()
        with self.assertRaises(KeyboardInterrupt):
            self.verify("interface")
        self.assertEqual(self.children[-1].wait.call_args_list[-1], call(timeout=5))
        self.kill.assert_called_once_with(self.children[-1].pid, signal.SIGTERM)
        self.assertEqual(len(self.commands), 2)

    def test_denied_signal_to_exited_process_preserves_cancellation(self):
        def finish_after_term(_):
            self.children[-1].poll.return_value = -signal.SIGTERM

        self.failure = (2, KeyboardInterrupt())
        self.kill.side_effect = [None, PermissionError()]
        self.pause.side_effect = finish_after_term
        with self.assertRaises(KeyboardInterrupt):
            self.verify("interface")
        child = self.children[-1]
        child.poll.assert_called_once_with()
        self.assertEqual(child.wait.call_args_list[-1], call(timeout=5))

    def test_denied_signal_to_live_process_is_still_an_error(self):
        child = Mock(pid=999, returncode=None)
        child.poll.return_value = None
        self.kill.side_effect = PermissionError()
        with self.assertRaises(PermissionError):
            verifier._cancel(child)
        child.wait.assert_called_once_with(timeout=5)

    def test_second_interrupt_during_grace_still_kills_and_reaps_children(self):
        self.failure = (1, KeyboardInterrupt())
        self.pause.side_effect = KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.verify()
        child, = self.children
        self.assertEqual(self.kill.call_args_list[-1], call(child.pid, signal.SIGKILL))
        self.assertEqual(child.wait.call_args_list[-1], call(timeout=5))

    def test_interface_only_exports_both_interfaces_in_memory(self):
        self.verify("interface")
        self.random_label.assert_not_called()
        self.events.assert_not_called()
        self.assertEqual(self.commands, [
            (["scripts/proof-kit"], 900),
            (self.docker() + ["--memory=720m", "--tmpfs", "/work:rw,size=80m,mode=1777",
                              "ubuntu:24.04", "timeout", "--kill-after=5s", "170s",
                              "sh", "-ec", verifier.INTERFACE], 180),
        ])
        script = verifier.INTERFACE
        self.assertEqual(script.count("/rattle "), 2)
        self.assertIn("/rattle interface --crate-name gate", script)
        self.assertIn("/gate/src/lib.rt", script)
        self.assertIn("/rattle interface --crate-name ratchet", script)
        self.assertIn("--interface gate.rti --codegen-interface gate.rtc /src/main.rt", script)
        self.assertIn("test -s ratchet.rti && test -s ratchet.rtc", script)
        self.assertNotIn("verdict", script)

    def test_full_runs_trusted_harness_on_the_candidate_verdict_and_cleans_up(self):
        self.verify()
        self.assertEqual(self.commands, [
            (["scripts/proof-kit"], 900),
            (self.docker() + ["--label", LABEL, "-v", f"{self.root}/scripts/verify-engine:/verify:ro",
                              "-v", f"{self.output.parent}:/work", "ubuntu:24.04",
                              "timeout", "--kill-after=5s", "2690s", "sh", "/verify"], 2700),
            (["sh", "tests/offline-engine.sh", "--engine", str(self.output)], 1200),
        ])
        self.assertFalse(self.output.parent.exists())
        self.kill.assert_not_called()
        self.assertEqual(self.live.read_bytes(), b"existing engine")
        self.assertEqual(self.log.read_text(), "step 1\nstep 2\nstep 3\n")


if __name__ == "__main__":
    unittest.main()

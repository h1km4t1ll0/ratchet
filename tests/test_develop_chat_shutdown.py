"""Recover only a reviewed verification interrupted by the paired host's shutdown."""

import asyncio
import json
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import AsyncMock, Mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_develop_chat_restart as restart
from test_develop_chat_retry import (
    BASE, CHAT, DIFF, FILE, GOAL, PROPOSAL, TIP, Candidate, Progress, approved, recovery, save_private,
)


class Shutdown(unittest.TestCase):
    def setUp(self):
        self.session = restart.Restart()
        self.addCleanup(self.session.doCleanups)
        self.session.setUp()
        self.fx = self.session.fx

    def running(self, stage="proof", code=130, *, stopped=True):
        """Keep poll() live until the host waits for a terminated worker."""
        fx = self.fx
        receipt = approved()
        evidence = recovery.Evidence(fx.run, receipt, receipt["reports"][-1], 5)
        candidate = Candidate(fx.root, fx.run, [FILE])
        original = None
        if fx.run == fx.original:
            evidence.checkpoint(candidate, GOAL, DIFF)
        else:
            original = fx.original.name
            evidence.match_diff(DIFF, recovery.load_at(fx.original.parent, original))
        progress = Progress(fx.run, GOAL, [FILE], BASE, "full", recheck_of=original)
        self.progress = progress
        progress.approved(receipt)
        progress.update("verifying", title=PROPOSAL["title"], summary=PROPOSAL["summary"], diff=DIFF)
        progress.checking(stage)
        save_private(fx.run / "checks.log", b"private compiler output")
        active = fx.status()
        self.assertEqual((active["stage"], active["checkStage"]), ("verifying", stage))
        self.assertFalse(active.get("canRecheck"))
        child = fx.proc
        child.returncode = None

        def finish():
            if stopped:
                progress.update("stopped", retryDraft=fx.original.name)
            child.returncode = child.poll.return_value = code
            return code

        def wait():
            if child.returncode is None:
                child.terminate.assert_called_once()
                return finish()
            return child.returncode

        child.wait.side_effect = wait
        return finish

    def close(self):
        self.fx.host.close()
        self.fx.proc.terminate.assert_called_once()
        self.fx.proc.wait.assert_called()

    def unavailable(self):
        self.assertIsNone(self.session.pair_again(close=False))
        self.session.deny_previous(self.fx.current)
        self.fx.launch.assert_called_once()
        self.fx.verify.assert_not_called()

    def restore(self, stage):
        fx = self.fx
        previous = fx.current
        self.close()
        self.assertIsNone(self.session.pair_again(close=False, chat="another-chat"))
        info = self.session.info()
        self.assertFalse(info["busy"])
        current = info["current"]
        self.assertIsNotNone(current)
        self.assertIs(current["restored"], True)
        self.assertEqual(current["restoredFrom"], previous["run"])
        self.assertRegex(current["run"], "^[0-9a-f]{32}$")
        self.assertNotEqual(current["run"], previous["run"])
        self.assertEqual((current["base"], current["goal"], current["files"]), (BASE, GOAL, [FILE]))
        self.assertEqual((current["stage"], current["reason"], current["checkStage"]),
                         ("stopped", "interrupted", stage))
        self.assertIs(current["verificationInterrupted"], True)
        self.assertIs(current["canRecheck"], True)
        self.assertEqual(current["task"]["reviewState"], "approved")
        self.assertFalse({"log", "diff", "pr", "branch", "revision"} & current.keys())
        self.assertNotIn("private", json.dumps(current))
        self.session.deny_previous(previous)
        fx.current = current
        self.assertEqual(fx.status(), current)
        self.assertIsNone(self.session.info("another-chat")["current"])
        fx.ask(fx.request(id="another-chat"), fail=True)
        fx.ask(fx.request(confirmed=False), fail=True)
        fx.verify.assert_not_called()

    def test_proof_steps_are_live_status_only_and_never_approve_a_draft(self):
        self.running()
        path = self.fx.run / "progress.json"
        self.assertNotIn("proofStep", self.fx.status())
        for step in ("gate", "theorem", "verdict"):
            self.progress.checking(step)
            self.progress.update()  # worker heartbeat
            state = self.fx.status()
            self.assertEqual((state["stage"], state["checkStage"], state.get("proofStep")),
                             ("verifying", "proof", step))
            self.assertFalse({"diff", "pr", "revision", "canRecheck"} & state.keys())
        self.progress.checking("tests")
        self.progress.checking("verdict")  # a late observer cannot resurrect proof status
        self.assertNotIn("proofStep", self.fx.status())
        self.assertNotIn("proofStep", json.loads(path.read_bytes()))
        self.progress.update("stopped")
        self.assertNotIn("proofStep", self.fx.status())

    def test_proof_steps_require_live_reviewed_evidence(self):
        self.running()
        path = self.fx.run / "progress.json"
        original = json.loads(path.read_bytes())
        original.update(proofStep="verdict", patchStats=[[2, 1]])
        task = original["task"]
        for invalid in (
                {"proofStep": "private compiler output"}, {"proofStep": ["verdict"]}, {"proofStep": 1},
                {"proofStep": None}, {"checkStage": "setup"}, {"checkStage": "tests"}, {"updated": 1},
                {"stage": "ready"}, {"stage": "stopped"}, {"stage": "applying"},
                {"task": dict(task, reviewState="checking")}, {"task": dict(task, completed=3)}):
            with self.subTest(invalid=invalid):
                save_private(path, json.dumps(dict(original, **invalid)).encode())
                state = self.fx.status()
                self.assertNotIn("proofStep", state)
                self.assertFalse({"diff", "pr", "revision"} & state.keys())
        self.progress.checking("verdict")
        self.restore("proof")
        self.assertNotIn("proofStep", self.fx.status())

    def test_only_numeric_patch_counts_can_cross_during_verification(self):
        self.running()
        path = self.fx.run / "progress.json"
        original = json.loads(path.read_bytes())
        def publish(**changes):
            save_private(path, json.dumps(dict(original, **changes)).encode())
        for value in ([[2, 1]], [[True, 1]], [], [[0, 0]], [[0, -1]], [[65537, 0]], [[1, 1, "private"]],
                      [[1, 2], [3, 4]], ["private"], [{"removed": 1}], None):
            with self.subTest(value=value):
                publish(patchStats=value)
                state = self.fx.status()
                self.assertEqual(state.get("patchStats"), [[2, 1]] if value == [[2, 1]] else None)
                self.assertEqual(state["stage"], "verifying")
                self.assertFalse({"diff", "pr", "title", "summary"} & state.keys())
                self.assertNotIn("private", json.dumps(state))
        for stage in ("starting", "mission", "applying", "stopping", "ready", "stopped"):
            publish(stage=stage, patchStats=[[2, 1]])
            self.assertNotIn("patchStats", self.fx.status())
        publish(patchStats=[[2, 1]], task=dict(original["task"], completed=3, reviewState="checking"))
        self.assertNotIn("patchStats", self.fx.status())

    def test_interrupted_proof_requires_explicit_retry_then_releases_only_verified_draft(self):
        self.running()
        self.restore("proof")
        fx = self.fx
        fx.launch.assert_called_once()
        fx.retry()  # Also rejects replay of the consumed confirmation.
        self.assertFalse(fx.current.get("verificationInterrupted"))
        fx.worker()
        self.assertNotIn("diff", fx.status())
        fx.proc.poll.return_value = 0
        ready = fx.status()
        self.assertEqual((ready["stage"], ready["revision"], ready["diff"]), ("ready", TIP, DIFF))
        self.assertIn("no new model calls", ready["pr"])
        self.assertFalse(ready.get("verificationInterrupted"))
        self.assertEqual((fx.launch.call_count, fx.verify.call_count), (2, 1))

    def test_setup_interruption_is_recoverable(self):
        self.running("setup")
        self.restore("setup")
        self.fx.launch.assert_called_once()

    def test_tests_interruption_is_recoverable(self):
        self.running("tests")
        self.restore("tests")
        self.fx.launch.assert_called_once()

    def test_interrupted_recheck_preserves_original_approval_and_replaces_consumed_run(self):
        fx = self.fx
        fx.fail_original()
        consumed = fx.status()
        fx.retry()
        self.running("tests")
        self.restore("tests")
        self.assertTrue(fx.current["recheck"])
        self.session.deny_previous(consumed)
        fx.retry()
        fx.worker()
        fx.proc.poll.return_value = 0
        ready = fx.status()
        self.assertEqual(ready["stage"], "ready")
        self.assertIn(fx.original.name, ready["pr"])
        self.assertEqual((fx.launch.call_count, fx.verify.call_count), (3, 1))

    def test_user_stop_still_pending_at_shutdown_is_never_reclassified(self):
        self.running()
        self.assertEqual(self.fx.status(stop=True)["stage"], "stopping")
        self.close()
        self.unavailable()

    def test_user_stop_confirmed_before_shutdown_stays_cancelled(self):
        finish = self.running()
        self.fx.status(stop=True)
        finish()
        stopped = self.fx.status()
        self.assertEqual(stopped["reason"], "cancelled")
        self.assertFalse(stopped.get("canRecheck"))
        self.fx.host.close()
        self.unavailable()

    def test_unobserved_exit_without_host_close_does_not_restore(self):
        finish = self.running()
        finish()
        self.unavailable()

    def test_unsolicited_130_before_shutdown_cannot_authorize_retry(self):
        finish = self.running()
        finish()
        self.fx.host.close()
        self.fx.proc.terminate.assert_not_called()
        self.unavailable()

    def test_exit_zero_during_shutdown_does_not_restore(self):
        self.running(code=0)
        self.close()
        self.unavailable()

    def test_signal_only_exit_during_shutdown_does_not_restore(self):
        self.running(code=-15)
        self.close()
        self.unavailable()

    def test_verification_failure_racing_shutdown_is_not_a_confirmed_interrupt(self):
        self.running(code=1)
        self.close()
        self.unavailable()

    def test_interface_stage_does_not_qualify(self):
        self.running("interface")
        self.close()
        self.unavailable()

    def test_exit_130_with_no_terminal_progress_does_not_restore(self):
        self.running(stopped=False)
        self.close()
        self.unavailable()

    def test_missing_receipt_at_shutdown_cannot_be_authorized_by_replacing_it_later(self):
        self.running()
        receipt = self.fx.run / "mission.json"
        backup = receipt.rename(self.fx.root / "backup")
        self.close()
        backup.rename(receipt)
        self.unavailable()

    def test_tampered_checkpoint_after_close_prevents_restore(self):
        self.running()
        self.close()
        save_private(self.fx.run / "change.diff", b"private")
        self.unavailable()

    def test_changed_progress_after_recovery_invalidates_retry(self):
        self.running()
        self.restore("proof")
        path = self.fx.run / "progress.json"
        changed = dict(json.loads(path.read_bytes()), checkStage="tests")
        save_private(path, json.dumps(changed).encode())
        self.fx.ask(self.fx.request(), fail=True)
        self.assertIsNone(self.session.info()["current"])
        self.fx.launch.assert_called_once()
        self.fx.verify.assert_not_called()


class BridgeShutdown(unittest.IsolatedAsyncioTestCase):
    async def test_repeated_cancellation_waits_for_inflight_handler_before_close(self):
        loop = asyncio.get_running_loop()
        started = asyncio.Event()
        release = threading.Event()
        order = []

        def handle(frame):
            loop.call_soon_threadsafe(started.set)
            if not release.wait(5):
                raise TimeoutError("Handler was never released.")
            order.append("handler finished")
            return {}

        host, peer = Mock(), Mock()
        host.handle.side_effect = handle
        host.close.side_effect = lambda: order.append("close")
        peer.stdout.readline = AsyncMock(return_value=b'{"ping":true}\n')

        async def service():
            try:
                await restart.chat_host.Host.serve(host, peer)
            finally:
                # Observe when the bridge can begin closing the host.
                host.close()

        task = asyncio.create_task(service())
        try:
            await asyncio.wait_for(started.wait(), 2)
            task.cancel()
            await asyncio.sleep(0)  # Deliver the first cancellation before the second.
            task.cancel()
            await asyncio.sleep(0)
        finally:
            release.set()
        with self.assertRaises(asyncio.CancelledError):
            await asyncio.wait_for(task, 2)
        self.assertEqual(order, ["handler finished", "close"])
        peer.stdin.write.assert_not_called()


if __name__ == "__main__":
    unittest.main()

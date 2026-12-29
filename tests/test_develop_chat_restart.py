"""Re-pair a chat host around synthetic missions. All providers and workers are fakes."""

import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_develop_chat_retry as fixtures
from test_develop_chat_retry import BASE, CHAT, DIFF, FILE, GOAL, PAIR, TENANT, TIP, chat_host, save_private


class Restart(unittest.TestCase):
    def setUp(self):
        # Compose the retry fixture so unittest never rediscovers its own suite here.
        self.fx = fixtures.Retry()
        self.addCleanup(self.fx.doCleanups)
        self.pair, self.tenant, self.generation = PAIR, TENANT, 0
        self.fx.ask = self.exchange
        self.fx.setUp()
        self.addCleanup(self.fx.tearDown)

    def exchange(self, request, *, fail=False):
        self.fx.n += 1
        seq = f"{self.fx.n:032x}"
        reply = self.fx.host.handle(dict(pair=self.pair, tenant=self.tenant, seq=seq,
                                         expires=9_000_000_000_000, request=request))
        self.assertEqual((reply["pair"], reply["seq"]), (self.pair, seq))
        key = "error" if fail else "data"
        self.assertIn(key, reply)
        return reply[key]

    def info(self, chat=CHAT):
        return self.exchange(dict(op="developInfo", id=chat))

    def pair_again(self, *, tenant=TENANT, files=None, close=True, chat=CHAT):
        fx = self.fx
        before = (fx.launch.call_count, fx.verify.call_count)
        if close:
            fx.proc.wait.return_value = fx.proc.poll.return_value
            fx.host.close()
        self.generation += 1
        self.pair, self.tenant = f"{self.generation:032x}", tenant
        fx.host = chat_host.Host(fx.root, tenant, files or [FILE])
        fx.host.bind(self.pair)
        info = self.info(chat)
        self.assertEqual((fx.launch.call_count, fx.verify.call_count), before)
        self.assertFalse(info["busy"])
        return info["current"]

    def restore(self, previous):
        state = self.pair_again()
        self.assertIsNotNone(state)
        self.assertIs(state["restored"], True)
        self.assertRegex(state["run"], "^[0-9a-f]{32}$")
        self.assertNotEqual(state["run"], previous["run"])
        self.assertEqual((state["base"], state["files"], state["goal"]), (BASE, [FILE], GOAL))
        self.assertEqual(state["task"], previous["task"])
        self.assertNotIn("private", json.dumps(state))
        self.assertIsNone(self.info("another-chat")["current"])
        self.assertEqual(self.info()["current"]["run"], state["run"])
        self.fx.current = state
        self.assertEqual(self.fx.status()["run"], state["run"])
        return state

    def deny_previous(self, previous):
        count = self.fx.launch.call_count
        for op in ("developStatus", "developStop", "developRecheck"):
            request = dict(op=op, run=previous["run"], id=CHAT)
            if op == "developRecheck":
                request["confirmed"] = True
            self.exchange(request, fail=True)
        self.assertEqual(self.fx.launch.call_count, count)

    def ready(self):
        fx = self.fx
        fx.fail_original()
        fx.retry()
        fx.worker()
        fx.proc.poll.return_value = 0
        result = fx.status()
        self.assertEqual(result["stage"], "ready")
        self.assertEqual((result["revision"], result["diff"]), (TIP, DIFF))
        self.assertEqual(result["pr"], (fx.run / "PR.md").read_text())
        return result

    def test_worker_elapsed_advances_only_on_snapshots_and_delay_uses_host_time(self):
        fx = self.fx
        now = 1_800_000_000_000
        start = 10_500_000_000
        with patch("time.monotonic_ns", return_value=start) as elapsed, \
                patch("time.time_ns", return_value=now * 1_000_000) as wall:
            worker = fixtures.Progress(fx.run, GOAL, [FILE], BASE, "full")
            elapsed.return_value = start + 999_999_999
            worker.update("mission")
            self.assertEqual(fx.status()["elapsedSeconds"], 0)
            elapsed.return_value = start + 31_000_000_000
            wall.return_value = (now + 29_999) * 1_000_000
            self.assertNotIn("workerDelayed", fx.status())
            wall.return_value += 1_000_000
            late = fx.status()
            self.assertIs(late["workerDelayed"], True)
            self.assertEqual(late["elapsedSeconds"], 0)
            self.assertFalse({"started", "updated"} & late.keys())
            wall.return_value = (now - 1000) * 1_000_000
            worker.update()
            fresh = fx.status()
            self.assertNotIn("workerDelayed", fresh)
            self.assertEqual(fresh["elapsedSeconds"], 31)
            wall.return_value += 31_000_000_000
            fx.proc.poll.return_value = 1
            stopped = fx.status()
            self.assertEqual(stopped["stage"], "stopped")
            self.assertNotIn("workerDelayed", stopped)

    def test_only_bounded_worker_elapsed_and_valid_heartbeat_times_are_public(self):
        fx = self.fx
        worker = fixtures.Progress(fx.run, GOAL, [FILE], BASE, "full")
        worker.update("verifying")
        path = fx.run / "progress.json"
        data = json.loads(path.read_text())
        for value in (None, True, False, -1, 1.5, "12", {}, [], 2**64):
            with self.subTest(value=value):
                record = dict(data, updated=value, elapsedSeconds=value, workerDelayed=True)
                save_private(path, json.dumps(record).encode())
                state = fx.status()
                self.assertEqual(state["stage"], "verifying")
                self.assertFalse({"started", "updated", "elapsedSeconds", "workerDelayed"} & state.keys())
        for updated in (0, 9_000_000_000_000):
            record = dict(data, updated=updated, elapsedSeconds=2**32 - 1)
            save_private(path, json.dumps(record).encode())
            state = fx.status()
            self.assertEqual(state["elapsedSeconds"], 2**32 - 1)
            self.assertNotIn("workerDelayed", state)
        save_private(path, json.dumps(dict(data, elapsedSeconds=2**32)).encode())
        self.assertNotIn("elapsedSeconds", fx.status())

    def test_recovered_duration_is_sealed_and_verification_retry_starts_at_zero(self):
        fx = self.fx
        fx.fail_original()
        path = fx.run / "progress.json"
        data = dict(json.loads(path.read_text()), elapsedSeconds=93, updated=1)
        save_private(path, json.dumps(data).encode())
        stopped = self.restore(fx.status())
        self.assertEqual(stopped["elapsedSeconds"], 93)
        self.assertNotIn("workerDelayed", stopped)
        fx.retry()
        self.assertNotIn("elapsedSeconds", fx.current)
        with patch("time.monotonic_ns", return_value=500_000_000_000):
            fx.worker()
        fx.proc.poll.return_value = 0
        ready = self.restore(fx.status())
        self.assertEqual((ready["stage"], ready["elapsedSeconds"]), ("ready", 0))
        self.assertNotIn("workerDelayed", ready)
        path = fx.run / "progress.json"
        save_private(path, json.dumps(dict(json.loads(path.read_text()), elapsedSeconds=1)).encode())
        self.assertIsNone(self.pair_again())

    def test_legacy_snapshot_recovery_never_invents_duration_or_delay(self):
        fx = self.fx
        fx.fail_original()
        path = fx.run / "progress.json"
        data = json.loads(path.read_text())
        data.pop("elapsedSeconds", None)
        save_private(path, json.dumps(dict(data, updated=1)).encode())
        restored = self.restore(fx.status())
        self.assertTrue(restored["canRecheck"])
        self.assertFalse({"elapsedSeconds", "workerDelayed", "started", "updated"} & restored.keys())

    def test_confirmed_failure_restores_with_new_run_id(self):
        self.fx.fail_original()
        stopped = self.fx.status()
        self.assertTrue(stopped["canRecheck"])
        current = self.restore(stopped)
        self.assertTrue(current["canRecheck"])
        self.assertEqual((current["stage"], current["reason"]), ("stopped", "proof"))
        self.assertFalse({"diff", "pr", "branch", "revision"} & current.keys())
        self.deny_previous(stopped)
        self.exchange(self.fx.request(id="another-chat"), fail=True)
        self.exchange(self.fx.request(confirmed=False), fail=True)
        self.assertTrue(self.fx.status()["canRecheck"])
        self.fx.launch.assert_called_once()
        self.fx.verify.assert_not_called()

    def test_close_confirms_finished_child_before_any_browser_poll(self):
        self.fx.fail_original("setup")
        state = self.pair_again()
        self.assertIsNotNone(state)
        self.assertTrue(state["restored"])
        self.assertEqual((state["reason"], state["canRecheck"]), ("setup", True))
        self.fx.launch.assert_called_once()

    def test_two_repairings_keep_the_original_public_run_as_their_source(self):
        self.fx.fail_original()
        original = self.fx.status()
        first = self.restore(original)
        second = self.restore(first)
        self.assertEqual(first["restoredFrom"], original["run"])
        self.assertEqual(second["restoredFrom"], original["run"])
        self.assertEqual(len({original["run"], first["run"], second["run"]}), 3)
        self.deny_previous(original)
        self.deny_previous(first)
        self.fx.launch.assert_called_once()
        self.fx.verify.assert_not_called()

    def test_only_one_of_two_independent_hosts_can_consume_the_same_restored_retry(self):
        fx = self.fx
        fx.fail_original()
        original = fx.status()
        first = self.restore(original)
        first_host, first_pair = fx.host, self.pair
        second = self.pair_again(close=False)
        self.assertIsNotNone(second)
        self.assertEqual(first["restoredFrom"], original["run"])
        self.assertEqual(second["restoredFrom"], original["run"])
        self.assertNotEqual(second["run"], first["run"])
        self.assertTrue(first["canRecheck"] and second["canRecheck"])
        fx.current = second
        fx.retry()
        self.assertEqual(fx.launch.call_count, 2)
        with patch.object(fx, "host", first_host), patch.object(self, "pair", first_pair):
            self.exchange(fx.request(run=first["run"]), fail=True)
        self.assertEqual(fx.launch.call_count, 2)
        self.assertEqual(fx.status()["run"], fx.current["run"])
        fx.verify.assert_not_called()

    def test_confirmed_exit_survives_without_explicit_close_and_other_chat_loading_first(self):
        self.fx.fail_original("tests")
        previous = self.fx.status()
        self.assertIsNone(self.pair_again(close=False, chat="another-chat"))
        current = self.info()["current"]
        self.assertIsNotNone(current)
        self.assertEqual((current["reason"], current["restored"], current["canRecheck"]), ("tests", True, True))
        self.assertNotEqual(current["run"], previous["run"])
        self.deny_previous(previous)
        self.fx.launch.assert_called_once()

    def test_new_mission_supersedes_a_prior_failure_with_the_same_goal(self):
        fx = self.fx
        fx.fail_original("setup")
        stale = fx.status()
        info = self.info()
        fx.current = self.exchange(dict(op="developStart", id=CHAT, input=GOAL, files=[FILE],
                                        token=info["token"], base=BASE, confirmed=True))
        fx.fail_original("tests")
        latest = self.restore(fx.status())
        self.assertEqual(latest["reason"], "tests")
        self.assertFalse(latest.get("recheck"))
        self.deny_previous(stale)
        self.assertEqual(fx.launch.call_count, 2)

    def test_explicit_retries_survive_two_restarts_and_supersede_the_first_failure(self):
        fx = self.fx
        fx.fail_original("setup")
        first = self.restore(fx.status())
        self.assertEqual(first["reason"], "setup")
        request = fx.request()
        fx.retry()
        fx.failing = "tests"
        with self.assertRaises(RuntimeError):
            fx.worker()
        fx.proc.poll.return_value = 1
        second = self.restore(fx.status())
        self.assertTrue(second["recheck"])
        self.assertEqual((second["reason"], second["canRecheck"]), ("tests", True))
        self.exchange(request, fail=True)
        fx.retry()
        fx.failing = None
        fx.worker()
        fx.proc.poll.return_value = 0
        final = self.restore(fx.status())
        self.assertEqual(final["stage"], "ready")
        self.assertIn("no new model calls", final["pr"])
        self.deny_previous(second)
        self.exchange(fx.request(), fail=True)
        self.assertEqual((fx.launch.call_count, fx.verify.call_count), (3, 2))

    def test_revalidated_ready_result_retains_the_exact_draft_without_a_new_worker(self):
        ready = self.ready()
        state = self.restore(ready)
        for key in ("stage", "branch", "revision", "diff", "pr", "recheck"):
            self.assertEqual(state[key], ready[key])
        self.assertFalse(state.get("canRecheck"))
        self.deny_previous(ready)
        self.exchange(self.fx.request(), fail=True)
        self.assertEqual((self.fx.launch.call_count, self.fx.verify.call_count), (2, 1))

    def test_ready_on_the_first_attempt_does_not_acquire_retry_metadata(self):
        # Simulate the original worker's terminal output with its own receipt
        # and draft writers. The host sees only the child exit and saved evidence.
        fx = self.fx
        receipt = fixtures.approved()
        candidate = fixtures.Candidate(fx.root, fx.run, [FILE])
        evidence = fixtures.recovery.Evidence(fx.run, receipt, receipt["reports"][-1], 5)
        evidence.checkpoint(candidate, GOAL, DIFF)
        draft = fixtures.develop._draft(candidate, TIP, fixtures.PROPOSAL, 5, "full", receipt)
        save_private(fx.run / "PR.md", draft.encode())
        with fixtures.Progress(fx.run, GOAL, [FILE], BASE, "full") as progress:
            progress.approved(receipt)
            progress.update("ready", title=fixtures.PROPOSAL["title"], summary=fixtures.PROPOSAL["summary"],
                            revision=TIP, diff=DIFF, checkStage=None)
        fx.proc.poll.return_value = 0
        complete = fx.status()
        self.assertEqual(complete["stage"], "ready")
        result = self.restore(complete)
        self.assertEqual((result["pr"], result["diff"], result["revision"]), (draft, DIFF, TIP))
        self.assertFalse(result.get("recheck"))
        self.assertFalse(result.get("canRecheck"))
        fx.launch.assert_called_once()
        fx.verify.assert_not_called()

    def test_unrelated_tenant_cannot_read_or_retry_another_tenants_result(self):
        self.fx.fail_original()
        previous = self.fx.status()
        self.assertIsNone(self.pair_again(tenant="demo-two"))
        self.deny_previous(previous)
        self.assertNotIn(GOAL, json.dumps(self.info(), ensure_ascii=False))
        self.assertTrue(self.restore(previous)["canRecheck"])

    def test_changed_head_invalidates_a_ready_result(self):
        completed = self.ready()
        self.fx.head = "d" * 40
        self.assertIsNone(self.pair_again())
        self.deny_previous(completed)
        self.assertNotIn("Change sample", json.dumps(self.info()))

    def test_new_allowlist_excluding_the_original_file_blocks_restore(self):
        self.fx.fail_original()
        stopped = self.fx.status()
        different = "src/other.rt"

        def git(path, op, *args):
            if op == "ls-tree":
                return f"100644 blob {BASE} 4\t{different}\0".encode()
            return self.fx.git(path, op, *args)

        with patch.object(chat_host, "_git", side_effect=git):
            self.assertIsNone(self.pair_again(files=[different]))
            self.deny_previous(stopped)
            self.assertNotIn(GOAL, json.dumps(self.info(), ensure_ascii=False))

    def test_tampered_ready_draft_never_restores_or_revives_the_previous_failure(self):
        done = self.ready()
        save_private(self.fx.run / "PR.md", b"unrelated private text")
        self.assertIsNone(self.pair_again())
        self.deny_previous(done)
        self.assertNotIn("private", json.dumps(self.info()))

    def test_changed_commit_cannot_reuse_a_saved_ready_result(self):
        done = self.ready()
        with patch.object(chat_host, "_head", side_effect=lambda path: BASE if path == self.fx.root else "e" * 40):
            self.assertIsNone(self.pair_again())
            self.deny_previous(done)

    def test_changed_chat_in_private_locator_cannot_redirect_a_mission(self):
        fx = self.fx
        fx.fail_original()
        stopped = fx.status()
        path = fx.run.parent / "last-mission.json"
        raw = path.read_bytes()
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(GOAL.encode(), raw)
        self.assertNotIn(DIFF.encode(), raw)
        record = dict(json.loads(raw), chat="another-chat")
        save_private(path, json.dumps(record, sort_keys=True, separators=(",", ":")).encode())
        self.assertIsNone(self.pair_again(chat="another-chat"))
        self.assertIsNone(self.info()["current"])
        self.deny_previous(stopped)

    def test_no_recovery_from_a_linked_or_public_locator(self):
        self.fx.fail_original()
        self.fx.status()
        path = self.fx.run.parent / "last-mission.json"
        source = path.rename(self.fx.root / "backup")
        path.symlink_to(source)
        self.assertIsNone(self.pair_again())
        path.unlink()
        source.rename(path)
        path.chmod(0o644)
        self.assertIsNone(self.pair_again())

    def test_no_handoff_for_an_exit_that_the_host_never_confirmed(self):
        self.fx.fail_original()
        self.assertIsNone(self.pair_again(close=False))
        self.fx.launch.assert_called_once()

    def test_lost_retry_launch_cannot_replay_its_original_confirmation_after_restart(self):
        self.fx.fail_original()
        saved = self.restore(self.fx.status())
        self.fx.launch.side_effect = OSError("private")
        self.exchange(self.fx.request(), fail=True)
        self.assertIsNone(self.pair_again())
        self.deny_previous(saved)
        self.assertEqual(self.fx.launch.call_count, 2)

    def test_ready_result_is_revalidated_even_when_the_same_tab_returns(self):
        state = self.restore(self.ready())
        save_private(self.fx.run / "change.diff", b"private")
        self.assertIsNone(self.info()["current"])
        self.deny_previous(state)

    def test_missing_approval_evidence_cannot_be_restored(self):
        self.fx.fail_original()
        state = self.fx.status()
        self.assertTrue(state["canRecheck"])
        (self.fx.run / "mission.json").rename(self.fx.root / "missing")
        self.assertIsNone(self.pair_again())
        self.deny_previous(state)

    def test_explicit_stop_cannot_become_a_recheck_even_if_it_left_a_complete_checkpoint(self):
        fx = self.fx
        fx.status(stop=True)
        fx.fail_original()
        stopped = fx.status()
        self.assertEqual(stopped["reason"], "cancelled")
        self.assertIsNone(self.pair_again())
        self.deny_previous(stopped)

    def test_abandoned_retry_does_not_restore_the_consumed_prior_failure(self):
        fx = self.fx
        fx.fail_original()
        stopped = fx.status()
        fx.retry()
        fx.proc.terminate.side_effect = lambda: setattr(fx.proc.poll, "return_value", 130)
        self.assertIsNone(self.pair_again())
        self.deny_previous(stopped)
        self.deny_previous(fx.current)
        self.assertEqual(fx.launch.call_count, 2)

    def test_ready_files_without_a_successful_child_exit_never_restore(self):
        fx = self.fx
        fx.fail_original()
        fx.retry()
        fx.worker()
        fx.proc.poll.return_value = 1
        self.assertEqual(fx.status()["stage"], "stopped")
        self.assertIsNone(self.pair_again())
        self.deny_previous(fx.current)


if __name__ == "__main__":
    unittest.main()

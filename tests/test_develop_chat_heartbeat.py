"""Finished development missions outlive the tab that started them."""

from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_develop_chat_restart as restart
from test_develop_chat_retry import DIFF, PAIR, TENANT, TIP, save_private


class Heartbeat(unittest.TestCase):
    def setUp(self):
        self.session = restart.Restart()
        self.addCleanup(self.session.doCleanups)
        self.session.setUp()
        self.fx = self.session.fx

    def pulse(self):
        pair = self.session.pair
        reply = self.fx.host.handle(dict(pair=pair, tenant=TENANT, ping=True))
        self.assertEqual(reply, dict(pair=pair, ok=True))

    def finish_retry(self):
        self.fx.fail_original()
        self.fx.retry()
        self.fx.worker()
        self.fx.proc.poll.return_value = 0

    def test_idle_tab_can_recover_the_completed_retry_after_host_loss(self):
        self.finish_retry()
        old = self.fx.current
        self.pulse()
        restored = self.session.pair_again(close=False)
        self.assertIsNotNone(restored)
        self.assertEqual((restored["stage"], restored["revision"], restored["diff"]), ("ready", TIP, DIFF))
        self.assertEqual(restored["pr"], (self.fx.run / "PR.md").read_text())
        self.assertEqual(restored["restoredFrom"], old["run"])
        self.assertNotEqual(restored["run"], old["run"])
        self.session.deny_previous(old)
        self.assertEqual((self.fx.launch.call_count, self.fx.verify.call_count), (2, 1))

    def test_pulse_retains_retry_without_starting_it(self):
        self.fx.fail_original("tests")
        self.pulse()
        state = self.session.pair_again(close=False)
        self.assertIsNotNone(state)
        self.assertEqual((state["reason"], state["canRecheck"]), ("tests", True))
        self.assertFalse({"diff", "pr", "revision"} & state.keys())
        self.fx.launch.assert_called_once()
        self.fx.verify.assert_not_called()

    def test_only_one_inspection_even_if_the_tab_never_returns(self):
        with patch.object(self.fx.host, "_status", wraps=self.fx.host._status) as inspect:
            self.pulse()
            inspect.assert_not_called()
            self.fx.fail_original()
            self.pulse()
            self.pulse()
            inspect.assert_called_once()
        self.session.pair_again(close=False)
        with patch.object(self.fx.host, "_status", wraps=self.fx.host._status) as inspect:
            self.pulse()
            inspect.assert_not_called()

    def test_malformed_or_foreign_pulse_cannot_confirm_a_result(self):
        self.fx.fail_original()
        ping = dict(pair=PAIR, tenant=TENANT, ping=True)
        for change in (dict(tenant="other"), dict(pair="f" * 32), dict(input="extra"), dict(ping=1)):
            with self.assertRaises(ValueError):
                self.fx.host.handle({**ping, **change})
        self.assertIsNone(self.session.pair_again(close=False))

    def test_stop_is_final_even_with_successful_files_on_disk(self):
        self.finish_retry()
        self.fx.proc.poll.return_value = None
        self.fx.status(stop=True)
        self.fx.proc.poll.return_value = 0
        self.pulse()
        self.assertIsNone(self.session.pair_again(close=False))

    def test_stop_after_idle_confirmation_consumes_the_retry_without_relaunch(self):
        self.fx.fail_original()
        self.pulse()
        stopped = self.fx.status(stop=True)
        self.assertEqual(stopped["reason"], "cancelled")
        self.assertNotIn("canRecheck", stopped)
        self.fx.proc.terminate.assert_not_called()
        self.fx.ask(self.fx.request(), fail=True)
        self.assertIsNone(self.session.pair_again(close=False))
        self.fx.launch.assert_called_once()

    def test_stop_after_a_successful_pulse_cannot_release_the_cached_diff(self):
        self.finish_retry()
        self.pulse()
        stopped = self.fx.status(stop=True)
        self.assertEqual(stopped["reason"], "cancelled")
        self.assertFalse({"diff", "pr", "canRecheck"} & stopped.keys())
        self.fx.proc.terminate.assert_not_called()
        self.assertIsNone(self.session.pair_again(close=False))

    def test_changed_draft_cannot_be_sealed(self):
        self.finish_retry()
        save_private(self.fx.run / "PR.md", b"private")
        self.pulse()
        self.assertIsNone(self.session.pair_again(close=False))

    def test_cannot_overwrite_a_newer_claim_or_leak_errors_to_the_bridge(self):
        self.fx.fail_original()
        locator = self.fx.run.parent / "last-mission.json"
        save_private(locator, b"private")
        self.pulse()
        self.assertEqual(locator.read_bytes(), b"private")
        self.assertIsNone(self.session.pair_again(close=False))


if __name__ == "__main__":
    unittest.main()

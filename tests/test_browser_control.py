"""Only the foreground terminal can drive Chromium during a handoff."""

from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
from browser_control import BrowserControl


class Handoff(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.output = []
        self.control = BrowserControl(self.request, True, self.output.append)

    def request(self, command):
        self.sent.append(command)
        return {"text": f"Snapshot s{len(self.sent)} · scroll 0/0\nPrivate\x1b[2J\u202e"}

    def test_owner_can_pause_and_resume_without_forwarding_agent_actions(self):
        self.control.agent({"input": "inspect"})
        self.control.terminal("/takeover")
        self.assertIn("Private", self.output[-1])
        self.assertNotIn("\x1b", self.output[-1])
        self.assertNotIn("\u202e", self.output[-1])
        self.control.terminal("select @e1 April")
        self.assertEqual(self.sent[-1], {"input": "select @e1 April", "snapshot": "s2"})
        for command in ("inspect", "/resume", "click @e1", "handoff"):
            self.assertEqual(self.control.agent({"input": command}), {"text": "@handoff"})
        self.assertEqual(len(self.sent), 3)
        with patch("time.time_ns", return_value=1_000_000_000):
            self.control.terminal("/resume")
        result = self.control.agent({"input": "click @e1", "snapshot": "s1"})
        self.assertIn("inspect", result["text"])
        self.assertEqual(len(self.sent), 3)
        with patch("time.time_ns", return_value=1_100_000_000):
            result = self.control.agent({"input": "observe", "id": "1001", "expires": 4001})
        self.assertIn("Snapshot s4", result["text"])
        self.control.terminal("click @e1")
        self.assertEqual(len(self.sent), 4)

    def test_approved_handoff_stops_agent_before_any_terminal_input(self):
        self.assertEqual(self.control.agent({"input": "handoff"}), {"text": "@handoff"})
        self.assertEqual(self.control.agent({"input": "observe"}), {"text": "@handoff"})
        self.assertEqual(self.sent, [])
        self.control.terminal("inspect")
        self.control.terminal("check @e2")
        self.assertEqual(self.sent[-1], {"input": "check @e2", "snapshot": "s1"})

    def test_redirected_streams_never_supply_commands_or_receive_page_text(self):
        control = BrowserControl(self.request, False, self.output.append)
        self.assertEqual(control.agent({"input": "handoff"}), {"text": "@handoff-offline"})
        control.terminal("/takeover")
        control.terminal("inspect")
        control.terminal("/resume")
        self.assertEqual(control.agent({"input": "inspect"}), {"text": "@handoff-offline"})
        self.assertEqual(self.sent, [])
        self.assertEqual(self.output, [])


class ReviewedCheckpoints(unittest.TestCase):
    def setUp(self):
        self.position = {"url": "https://example.org/guide", "top": 600}
        self.store = Mock()
        self.store.read.return_value = None
        self.store.validate.side_effect = lambda value: value
        self.display = Mock()
        self.request = Mock(return_value=self.position)
        self.control = BrowserControl(self.request, True, self.display, checkpoint=self.store)
        self.enter = self.control.terminal

    def test_start_local_save_review_and_confirm_only_from_terminal(self):
        self.request.assert_not_called()
        self.store.read.assert_not_called()
        self.assertEqual(self.control.agent({"input": "inspect"}), {"text": "@handoff"})
        self.enter("/save")
        self.request.assert_called_once_with({"checkpoint": "capture"})
        self.assertIn("https://example.org/guide", self.display.call_args.args[0])
        self.assertIn("600", self.display.call_args.args[0])
        self.store.save.assert_not_called()
        self.control.agent({"input": "/confirm save"})
        self.store.save.assert_not_called()
        self.enter("/confirm save")
        self.store.save.assert_called_once_with(self.position, expected=None)
        self.enter("/confirm save")
        self.store.save.assert_called_once()
        self.assertTrue(self.control.paused)

    def test_review_is_one_shot_and_rechecks_page_and_disk(self):
        for other in ("/cancel", "/confirm restore", "/help", "/resume"):
            self.enter("/save")
            self.enter(other)
            self.enter("/confirm save")
            self.store.save.assert_not_called()
        self.request.return_value = {"text": "Snapshot s1 · scroll 0/0"}
        self.enter("/takeover")
        self.request.return_value = self.position
        self.enter("/save")
        self.request.return_value = dict(self.position, top=650)
        self.enter("/confirm save")
        self.store.save.assert_not_called()
        self.store.read.return_value = self.position
        self.enter("/restore")
        self.store.read.return_value = dict(self.position, url="https://example.org/different")
        self.request.reset_mock()
        self.enter("/confirm restore")
        self.request.assert_not_called()
        self.assertTrue(self.control.paused)

    def test_restore_stays_local_until_resume_and_fresh_inspection(self):
        self.store.read.return_value = self.position
        self.enter("/restore")
        self.request.assert_not_called()
        self.request.return_value = {"text": "Snapshot s3 · scroll 600/900"}
        self.enter("/confirm restore")
        self.request.assert_called_once_with({"checkpoint": "restore", **self.position})
        self.assertEqual(self.control.snapshot, "s3")
        self.assertEqual(self.control.agent({"input": "observe"}), {"text": "@handoff"})
        with patch("time.time_ns", return_value=1_000_000_000):
            self.enter("/resume")
        self.request.reset_mock()
        self.enter("/restore")
        self.control.agent({"input": "click @e1", "snapshot": "s3"})
        self.request.assert_not_called()
        self.request.return_value = {"text": "Stale"}
        with patch("time.time_ns", return_value=1_100_000_000):
            self.control.agent({"input": "observe", "id": "1001", "expires": 4001,
                                "checkpoint": "restore", **self.position})
        self.request.assert_called_once_with({"input": "observe", "snapshot": ""})
        self.control.agent({"input": "click @e1", "snapshot": "s3"})
        self.request.assert_called_once()

    def test_queued_requests_cannot_observe_after_release(self):
        with patch("time.time_ns", return_value=1_000_000_000):
            self.enter("/resume")
        with patch("time.time_ns", return_value=5_000_000_000):
            for envelope in ({}, {"id": "1000", "expires": 4000}, {"id": "1001", "expires": 4001},
                             {"id": "7000", "expires": 10000}, {"id": "old", "expires": 8000}):
                self.control.agent({"input": "inspect", **envelope})
            self.request.assert_not_called()
        with patch("time.time_ns", return_value=1_100_000_000):
            self.control.agent({"input": "observe", "id": "999", "expires": 3999})
            self.request.assert_not_called()
            self.request.return_value = {"text": "Snapshot s8 · scroll 0/0"}
            self.control.agent({"input": "inspect", "id": "1090", "expires": 4090})
            self.request.assert_called_once()

    def test_delete_is_reviewed_and_errors_do_not_disclose_data(self):
        self.store.read.return_value = self.position
        self.enter("/forget")
        self.store.forget.assert_not_called()
        self.enter("/confirm forget")
        self.store.forget.assert_called_once_with(expected=self.position)
        self.store.read.side_effect = OSError("private file content")
        self.enter("/restore")
        self.enter("/confirm restore")
        self.request.assert_not_called()
        self.assertNotIn("private file content", str(self.display.call_args_list))
        self.assertTrue(self.control.paused)

    def test_invalid_page_and_expired_confirmation_fail_closed(self):
        self.store.validate.side_effect = ValueError("private URL")
        self.enter("/save")
        self.assertNotIn("private URL", str(self.display.call_args_list))
        self.store.validate.side_effect = lambda value: value
        with patch("browser_control.monotonic", return_value=2):
            self.enter("/save")
        with patch("browser_control.monotonic", return_value=200):
            self.enter("/confirm save")
        self.store.save.assert_not_called()
        self.assertTrue(self.control.paused)

    def test_disabled_and_non_interactive_never_use_checkpoint_protocol(self):
        disabled = BrowserControl(self.request, True, self.display)
        self.request.return_value = {"text": "Snapshot s1 · scroll 0/0"}
        disabled.terminal("/takeover")
        self.request.reset_mock()
        disabled.terminal("/save")
        disabled.terminal("/confirm save")
        self.request.assert_not_called()
        with self.assertRaises(ValueError):
            BrowserControl(self.request, False, self.display, checkpoint=self.store)


if __name__ == "__main__":
    unittest.main()

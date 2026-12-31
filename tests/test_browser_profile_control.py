"""A profile never grants access because it was saved or previously shared."""

from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
from browser_control import BrowserControl


class ProfileControl(unittest.TestCase):
    profile = "profile demo · tenant workshop · https://example.org"

    def setUp(self):
        wall = patch("time.time_ns", return_value=1_000_000_000)
        clock = patch("browser_control.monotonic", return_value=10)
        self.wall = wall.start()
        self.clock = clock.start()
        self.addCleanup(wall.stop)
        self.addCleanup(clock.stop)
        self.request = Mock(return_value={"text": "Snapshot s5 · scroll 0/0"})
        self.output = []
        self.local = []
        self.control = BrowserControl(self.request, True, self.output.append,
                                      profile=self.profile, on_control=self.local.append)
        self.enter = self.control.terminal

    def send(self, command, issued=1001, **fields):
        message = {"input": command, "id": str(issued), "expires": issued + 3000}
        return self.control.agent({**message, **fields})["text"]

    def share(self):
        self.enter("/share")
        for part in (self.profile, "tenant administrators", "model", "approved", "5 minutes", "/confirm share"):
            self.assertIn(part, self.output[-1])
        self.enter("/confirm share")
        self.assertFalse(self.control.paused)
        self.wall.return_value += 100_000_000

    def test_requires_foreground_and_excludes_checkpoints(self):
        for interactive, options in ((False, {}), (True, {"checkpoint": Mock()})):
            with self.assertRaises(ValueError):
                BrowserControl(self.request, interactive, self.output.append, profile=self.profile, **options)
        for label in ("", " ", "name\n/confirm share", {"profile": "sample"}):
            with self.assertRaises(ValueError):
                BrowserControl(self.request, True, self.output.append, profile=label)
        plain = BrowserControl(self.request, True, self.output.append)
        plain.terminal("/takeover")
        self.request.reset_mock()
        for line in ("/share", "/confirm share", "/save-exit", "/confirm save-exit"):
            self.assertIsNone(plain.terminal(line))
        self.assertTrue(plain.paused)
        self.request.assert_not_called()

    def test_release_requires_one_exact_current_confirmation(self):
        self.assertEqual(self.local, [True])
        self.assertEqual(self.send("inspect"), "@handoff")
        self.enter("/resume")
        self.assertIn("/share", self.output[-1])
        for line in ("/resume", "/cancel", "/help", "/confirm share ", "/confirm save-exit"):
            self.enter("/share")
            self.assertIsNone(self.enter(line))
            self.enter("/confirm share")
            self.assertTrue(self.control.paused)
        self.enter("/share")
        self.assertEqual(self.send("/confirm share"), "@handoff")
        self.clock.return_value += 60
        self.enter("/confirm share")
        self.assertTrue(self.control.paused)
        self.request.assert_not_called()

    def test_requires_new_inspection_and_fresh_non_replayed_actions(self):
        self.share()
        self.send("click @e1", snapshot="s4")
        self.send("inspect", 1000)
        self.send("observe", 1101)
        self.send("inspect", expires=4002)
        self.send("inspect", id=1001)
        self.request.assert_not_called()
        self.request.return_value = {"text": "Stale"}
        self.send("inspect")
        self.send("click @e1", 1002, snapshot="s4")
        self.request.assert_called_once()
        self.request.return_value = {"text": "Snapshot s5 · scroll 0/0"}
        self.send("observe", 1003)
        self.request.reset_mock()
        self.send("click @e1", 1003, snapshot="s5")
        self.send("click @e1", 1004, snapshot="s4")
        self.send("click @e1", 1005, snapshot="s5", expires=True)
        self.send("click @e1", 1006)
        self.wall.return_value = 4_100_000_000
        self.send("click @e1", 1007, snapshot="s5")
        self.request.assert_not_called()
        self.send("click @e1", 4000, snapshot="s5")
        self.request.assert_called_once_with({"input": "click @e1", "snapshot": "s5"})

    def test_broker_cannot_speak_or_observe_host_protocol(self):
        self.share()
        self.control.agent(None)
        self.send("/confirm save-exit")
        self.send({"profile": "save-exit"})
        self.send("inspect", snapshot={"checkpoint": "capture"})
        self.request.assert_not_called()
        self.request.return_value = {"text": "Snapshot s8 · scroll 0/0", "profile": "PRIVATE"}
        result = self.send("inspect", profile="save-exit", checkpoint="restore", url="PRIVATE")
        self.assertNotIn("PRIVATE", result)
        self.request.assert_called_once_with({"input": "inspect", "snapshot": ""})
        for serial, bad in enumerate((None, [], {"profile": "PRIVATE"}, {"text": {"profile": "PRIVATE"}}), 1002):
            self.request.return_value = bad
            self.assertNotIn("PRIVATE", str(self.send("inspect", serial)))

    def test_takeover_and_handoff_revoke_until_new_review(self):
        self.share()
        self.send("inspect")
        self.enter("/takeover")
        self.assertEqual(self.send("inspect", 1004), "@handoff")
        self.enter("/resume")
        self.assertTrue(self.control.paused)
        self.share()
        self.request.reset_mock()
        self.send("inspect", 1099)
        self.send("click @e1", 1101, snapshot="s5")
        self.assertEqual(self.send("handoff", 1102), "@handoff")
        self.assertEqual(self.send("inspect", 1103), "@handoff")
        self.assertEqual(self.local, [True, False, True, False, True])
        self.request.assert_not_called()

    def test_ping_revokes_and_grant_cannot_be_extended_while_shared(self):
        self.share()
        self.clock.return_value += 299
        self.enter("/share")
        self.enter("/confirm share")
        self.control.tick()
        self.assertFalse(self.control.paused)
        self.clock.return_value += 1
        self.control.tick()
        self.control.tick()
        self.assertEqual(self.local, [True, False, True])
        self.assertEqual(self.send("inspect"), "@handoff")
        self.request.assert_not_called()

    def test_expiry_without_ping_and_during_request(self):
        self.share()
        self.wall.return_value += 300_000_000_000
        self.assertEqual(self.send("inspect", 301001), "@handoff")
        self.request.assert_not_called()
        self.share()

        def slow_request(_):
            self.clock.return_value += 300
            return {"text": "Snapshot s6 · PRIVATE"}

        self.request.side_effect = slow_request
        self.assertEqual(self.send("inspect", 301101), "@handoff")
        self.request.assert_called_once()
        self.assertTrue(self.control.paused)

    def test_save_exit_is_local_confirmed_one_shot(self):
        self.share()
        self.enter("/save-exit")
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.enter("/takeover")
        self.enter("/save-exit")
        self.assertIn(self.profile, self.output[-1])
        self.assertIn("/confirm save-exit", self.output[-1])
        self.enter("inspect")
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.enter("/save-exit")
        self.clock.return_value += 61
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.enter("/save-exit")
        self.assertEqual(self.enter("/confirm save-exit"), "save-exit")
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.assertTrue(self.control.paused)


if __name__ == "__main__":
    unittest.main()

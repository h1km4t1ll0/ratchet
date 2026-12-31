"""Only the foreground terminal can drive Chromium during a handoff."""

from pathlib import Path
import sys
import unittest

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
        self.control.terminal("/resume")
        result = self.control.agent({"input": "click @e1", "snapshot": "s1"})
        self.assertIn("inspect", result["text"])
        self.assertEqual(len(self.sent), 3)
        self.assertIn("Snapshot s4", self.control.agent({"input": "observe"})["text"])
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


if __name__ == "__main__":
    unittest.main()

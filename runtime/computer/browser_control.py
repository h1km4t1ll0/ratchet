"""Serialize agent and terminal requests over the same restricted browser adapter."""

import re


class BrowserControl:
    def __init__(self, request, interactive, display):
        self.request = request
        self.interactive = interactive
        self.display = display
        self.paused = False
        self.refresh = False
        self.snapshot = ""

    def _pause(self):
        self.paused = True
        self.refresh = True
        self.snapshot = ""
        if self.interactive:
            self.display("Local control. Hex cannot inspect or act. Enter inspect for the current page, "
                         "/help for commands or /resume to allow new requests. Do not enter secrets.")

    def agent(self, message):
        command = message.get("input")
        if not self.paused and command == "handoff":
            self._pause()
        if self.paused:
            return {"text": "@handoff" if self.interactive else "@handoff-offline"}
        if self.refresh and command not in ("inspect", "observe"):
            return {"text": "Local control ended. Use inspect before acting."}
        result = self.request(message)
        self.refresh = False
        return result

    def terminal(self, line):
        if not self.interactive:
            return
        if line == "/takeover":
            self._pause()
            line = "inspect"
        elif not self.paused:
            self.display("Type /takeover to pause Hex before its next action.")
            return
        elif line == "/resume":
            self.paused = False
            self.snapshot = ""
            self.display("Local control ended. Hex needs a new approved inspection to continue.")
            return
        elif line == "/help":
            self.display("inspect · open https://… · click @e1 · fill @e1 sample text · check @e1 · "
                         "uncheck @e1 · select @e1 label · press Enter/Tab/Escape · scroll up/down · /resume")
            return
        result = self.request({"input": line, "snapshot": self.snapshot})
        text = result["text"]
        match = re.match(r"^Snapshot (s[0-9]+) ", text)
        self.snapshot = match[1] if match else ""
        self.display("".join(c for c in text if c.isprintable() or c == "\n"))

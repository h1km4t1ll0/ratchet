"""Serialize agent and terminal requests over the same restricted browser adapter."""

import re
import time
from time import monotonic


def _snapshot(text):
    match = re.match(r"^Snapshot (s[0-9]+) ", text)
    return match[1] if match else ""


class BrowserControl:
    def __init__(self, request, interactive, display, checkpoint=None, on_control=None):
        if checkpoint is not None and not interactive:
            raise ValueError("Checkpoints require a foreground terminal.")
        self.request = request
        self.interactive = interactive
        self.display = display
        self.checkpoint = checkpoint
        self.pending = None
        self.released = None
        self.on_control = on_control
        self.refresh = checkpoint is not None
        self.snapshot = ""
        self._set_local(checkpoint is not None)

    def _set_local(self, paused):
        self.paused = paused
        if self.on_control:
            self.on_control(paused)

    def _pause(self):
        self._set_local(True)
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
        if self.refresh:
            # The broker stamps each approved request with its Unix millisecond
            # ID. A request queued during local control cannot inspect on release.
            issued = message.get("id")
            expires = message.get("expires")
            now = time.time_ns() // 1_000_000
            if (not isinstance(issued, str) or not re.fullmatch(r"[0-9]{1,20}", issued)
                    or type(expires) is not int or expires != int(issued) + 3000
                    or not self.released < int(issued) <= now < expires):
                return {"text": "Inspection expired or queued before release. Request a new inspection."}
        # Only the terminal can speak the checkpoint protocol. Do not forward
        # additional broker fields or return local adapter metadata.
        result = self.request({"input": command, "snapshot": message.get("snapshot", "")})
        text = result["text"]
        if _snapshot(text):
            self.refresh = False
        return {"text": text}

    def _show(self, result):
        text = result["text"]
        self.snapshot = _snapshot(text)
        self.display("".join(c for c in text if c.isprintable() or c == "\n"))

    def _capture(self):
        return self.checkpoint.validate(self.request({"checkpoint": "capture"}))

    def _review(self, action):
        prior = self.checkpoint.read()
        if action == "save":
            position = self._capture()
            effect = ("Replace the saved checkpoint" if prior else "Save this checkpoint")
            effect += " in a private local file. Cancel if the path contains a secret."
        else:
            if prior is None:
                self.display("No checkpoint saved for this installation, user, tenant and site.")
                return
            position = prior
            effect = ("Delete this local checkpoint." if action == "forget" else
                      "Open this URL in Chromium and restore the scroll position. This contacts the site.")
        self.display(f"{effect}\n{position['url']} · scroll {position['top']} px\n"
                     f"Type /confirm {action} within 60 seconds or /cancel. Any other input cancels this review.")
        self.pending = (action, prior, position, monotonic())

    def _confirm(self, line, pending):
        if not pending or line != "/confirm " + pending[0] or monotonic() - pending[3] > 60:
            self.display("No matching review. Request a new checkpoint review.")
            return
        action, prior, position, _ = pending
        if self.checkpoint.read() != prior or (action == "save" and self._capture() != position):
            self.display("The page or saved checkpoint changed. Review it again.")
            return
        if action == "save":
            self.checkpoint.save(position, expected=prior)
            self.display("Checkpoint saved. Only the URL and scroll position can be restored.")
        elif action == "forget":
            self.checkpoint.forget(expected=prior)
            self.display("Local checkpoint deleted. The open page is unchanged.")
        else:
            self.snapshot = ""
            self._show(self.request({"checkpoint": "restore", **position}))
            self.display("Still under local control. Review the page before using /resume.")

    def terminal(self, line):
        if not self.interactive:
            return
        pending, self.pending = self.pending, None
        if line == "/takeover":
            self._pause()
            line = "inspect"
        elif not self.paused:
            self.display("Type /takeover to pause Hex before its next action.")
            return
        elif line == "/resume":
            self.released = time.time_ns() // 1_000_000
            self._set_local(False)
            self.snapshot = ""
            self.display("Local control ended. Hex needs a new approved inspection to continue.")
            return
        elif line == "/help":
            self.display("inspect · open https://… · click @e1 · fill @e1 sample text · check @e1 · "
                         "uncheck @e1 · select @e1 label · press Enter/Tab/Escape · scroll up/down · /resume")
            if self.checkpoint is not None:
                self.display("Review a local checkpoint with /save, /restore or /forget. Use /cancel to discard a review.")
            return
        elif line.startswith("/"):
            try:
                if self.checkpoint is None:
                    self.display("Unknown command. Use /help. To enable checkpoints start with --checkpoint and a site.")
                elif line in ("/save", "/restore", "/forget"):
                    self._review(line[1:])
                elif line == "/cancel":
                    self.display("Review cancelled.")
                elif line.startswith("/confirm "):
                    self._confirm(line, pending)
                else:
                    self.display("Unknown command. Use /help.")
            except BrokenPipeError:
                raise
            except (OSError, ValueError):
                self.display("Checkpoint unavailable. Check file permissions and use a simple public path on "
                             "the paired site without a query or fragment. Local control is still active.")
            return
        self._show(self.request({"input": line, "snapshot": self.snapshot}))

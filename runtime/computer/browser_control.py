"""Serialize agent and terminal requests over the same restricted browser adapter."""

import re
import time
from time import monotonic


def _reply_text(result):
    text = result.get("text") if isinstance(result, dict) else None
    return text if isinstance(text, str) else "Browser reply unavailable. Use inspect."


def _snapshot(text):
    match = re.match(r"^Snapshot (s[0-9]+) ", text)
    return match[1] if match else ""


class BrowserControl:
    def __init__(self, request, interactive, display, checkpoint=None, on_control=None, profile=None):
        if profile is not None:
            if not interactive or checkpoint is not None:
                raise ValueError("Profiles require a foreground terminal without checkpoint mode.")
            if not isinstance(profile, str) or not profile.strip() or not profile.isprintable():
                raise ValueError("Invalid browser profile label.")
        if checkpoint is not None and not interactive:
            raise ValueError("Checkpoints require a foreground terminal.")
        self.request = request
        self.interactive = interactive
        self.display = display
        self.checkpoint = checkpoint
        self.profile = profile
        self.share_until = None
        self.last_request = None
        self.pending = None
        self.released = None
        self.on_control = on_control
        self.refresh = checkpoint is not None or profile is not None
        self.snapshot = ""
        self._set_local(self.refresh)

    def _set_local(self, paused):
        self.paused = paused
        if self.on_control:
            self.on_control(paused)

    def _pause(self):
        self._set_local(True)
        self.share_until = None
        self.pending = None
        self.refresh = True
        self.snapshot = ""
        if self.interactive:
            resume = "/share to review sharing" if self.profile else "/resume to allow new requests"
            self.display("Local control. Hex cannot inspect or act. Enter inspect for the current page, "
                         f"/help for commands or {resume}. Do not enter secrets.")

    def _release(self):
        self.released = time.time_ns() // 1_000_000
        self.last_request = self.released
        self.snapshot = ""
        self._set_local(False)
        self.display("Local control ended. Hex needs a new approved inspection to continue.")

    def tick(self):
        # Also check elapsed wall time on platforms whose monotonic clock stops during sleep.
        if self.share_until is None:
            return
        if monotonic() >= self.share_until or time.time_ns() // 1_000_000 >= self.released + 300_000:
            self.display("Profile sharing expired.")
            self._pause()

    def _fresh_request(self, message):
        # The broker stamps each approved request with its Unix millisecond ID.
        issued = message.get("id")
        expires = message.get("expires")
        now = time.time_ns() // 1_000_000
        if (not isinstance(issued, str) or not re.fullmatch(r"[0-9]{1,20}", issued)
                or type(expires) is not int or expires != int(issued) + 3000
                or not self.last_request < int(issued) <= now < expires):
            return False
        self.last_request = int(issued)
        return True

    def agent(self, message):
        self.tick()
        if not isinstance(message, dict):
            return {"text": "Unsupported browser request."}
        command = message.get("input")
        if not self.paused and command == "handoff":
            self._pause()
        if self.paused:
            return {"text": "@handoff" if self.interactive else "@handoff-offline"}
        snapshot = message.get("snapshot", "")
        if not isinstance(command, str) or not isinstance(snapshot, str) or command.startswith("/"):
            return {"text": "Unsupported browser request."}
        if command not in ("inspect", "observe"):
            if self.refresh or (self.profile and snapshot != self.snapshot):
                return {"text": "Use inspect before acting on the current page."}
        if (self.refresh or self.profile) and not self._fresh_request(message):
            return {"text": "Request expired or queued before release. Request a new inspection."}
        # Only the terminal can speak the host protocol. Never forward additional
        # broker fields or return adapter metadata, even on an invalid reply.
        result = self.request({"input": command, "snapshot": snapshot})
        self.tick()
        if self.paused:
            return {"text": "@handoff"}
        text = _reply_text(result)
        current = _snapshot(text)
        if self.profile:
            self.snapshot = current
            self.refresh = not current
        elif current:
            self.refresh = False
        return {"text": text}

    def _profile_command(self, line, pending):
        if line in ("/share", "/save-exit"):
            action = line[1:]
            if action == "share":
                warning = ("For up to 5 minutes, tenant administrators and the selected model can see "
                           "authenticated page content. Hex can perform approved actions as the signed-in "
                           "account. Use /takeover to stop sharing.")
            else:
                warning = ("Close the browser and save this profile locally, including sign-ins and site "
                           "data. Ctrl+C exits without saving changes. Site actions cannot be undone here.")
            self.display(f"{self.profile}\n{warning}\nType /confirm {action} within 60 seconds. "
                         "Any other input cancels this review.")
            self.pending = (action, monotonic() + 60, time.time_ns() + 60_000_000_000)
        elif line == "/cancel":
            self.display("Review cancelled.")
        elif line.startswith("/confirm "):
            if (not pending or line != "/confirm " + pending[0]
                    or monotonic() >= pending[1] or time.time_ns() >= pending[2]):
                self.display("No matching review. Request a new profile review.")
            elif pending[0] == "save-exit":
                return "save-exit"
            else:
                self.share_until = monotonic() + 300
                self._release()
        else:
            self.display("Use /share to review profile access or /save-exit to review saving and closing.")

    def _show(self, result):
        text = _reply_text(result)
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
        self.tick()
        pending, self.pending = self.pending, None
        if line == "/takeover":
            self._pause()
            line = "inspect"
        elif not self.paused:
            self.display("Type /takeover to pause Hex before its next action.")
            return
        elif line == "/resume" and not self.profile:
            self._release()
            return
        elif line == "/help":
            self.display("inspect · open https://… · click @e1 · fill @e1 sample text · check @e1 · "
                         "uncheck @e1 · select @e1 label · press Enter/Tab/Escape · scroll up/down")
            if self.profile:
                self.display("Review access with /share or save and close with /save-exit. "
                             "Use /cancel to discard a review. Ctrl+C exits without saving changes.")
            else:
                self.display("Use /resume to allow new requests.")
            if self.checkpoint is not None:
                self.display("Review a local checkpoint with /save, /restore or /forget. Use /cancel to discard a review.")
            return
        elif line.startswith("/"):
            if self.profile:
                return self._profile_command(line, pending)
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

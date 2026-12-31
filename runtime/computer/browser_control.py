"""Serialize agent and terminal requests over the same restricted browser adapter."""

import math
import re
import secrets
import time
import unicodedata
from time import monotonic
from typing import NamedTuple, Optional


_UNAVAILABLE = "Browser reply unavailable. Use inspect."
_NAMED_LIMITS = ("The selected model can see authenticated content. "
                 "Shared chat history can include results.")
_PROFILE_ERRORS = {
    "@handoff", "Invalid browser action.",
    "Stale browser snapshot or element. Use inspect before deciding what to do next.",
    "Action unavailable. Inspect again and check the allowed site, action and element.",
}


class _ProfileReview(NamedTuple):
    action: str
    minutes: Optional[int]
    deadline: float
    cutoff_ns: int
    owner: str
    challenge: str


def _reply_text(result):
    text = result.get("text") if isinstance(result, dict) else None
    return text if isinstance(text, str) else _UNAVAILABLE


def _snapshot(text):
    match = re.match(r"^Snapshot (s[0-9]+) ", text)
    return match[1] if match else ""


def _profile_sequence(text):
    # browserProtocol produces three mandatory lines, then at most 100
    # numbered controls. Page text cannot introduce a second physical row.
    if len(text) > 9000 or any(c != "\n" and unicodedata.category(c) in
                              ("Cc", "Cf", "Cs", "Zl", "Zp") for c in text):
        return 0
    lines = text.split("\n")
    if not 3 <= len(lines) <= 103:
        return 0
    # Reverse-flow containers can scroll to a negative top offset.
    header = re.fullmatch(r"Snapshot s([1-9][0-9]{0,15}) · scroll "
                          r"(?:0|-?[1-9][0-9]{0,9})/(?:0|[1-9][0-9]{0,9})", lines[0])
    if not header or int(header[1]) >= 2**53:
        return 0
    if not (re.fullmatch(r'Page "(?:[^"\\]|\\["\\]){0,100}"', lines[1])
            and re.fullmatch(r'Visible text "(?:[^"\\]|\\["\\]){0,1800}"', lines[2])):
        return 0
    seen = set()
    remaining = 4300
    for index, row in enumerate(lines[3:], 3):
        if index == len(lines) - 1 and row == "More controls omitted. Scroll to inspect another area.":
            break
        remaining -= len(row) + 1
        ref = re.fullmatch(r'([1-9][0-9]{0,15}) \S+ @e\1 .{0,30} "(?:[^"\\]|\\["\\]){0,90}"(?: .+)?', row)
        if remaining < 0 or not ref or int(ref[1]) >= 2**53 or ref[1] in seen:
            return 0
        seen.add(ref[1])
    return int(header[1])


def _profile_action(command):
    # Keep one bounded command on the private pipe. The adapter owns
    # origin, current element identity and actionability checks.
    if len(command) > 2048 or any(unicodedata.category(c) in ("Cc", "Cs", "Zl", "Zp") for c in command):
        return False
    if len(command.encode("utf-8")) > 2048:
        return False
    if command in ("inspect", "observe", "press Enter", "press Tab", "press Escape", "scroll up", "scroll down"):
        return True
    if re.fullmatch(r"open https://[a-zA-Z0-9.-]+(?::443)?(?:[/?#]\S*)?", command):
        return True
    action = re.fullmatch(r"(click|check|uncheck|fill|select) (?:@e)?([1-9][0-9]{0,15})(?: (.+))?", command)
    return bool(action and int(action[2]) < 2**53 and bool(action[3]) == (action[1] in ("fill", "select")))


class BrowserControl:
    def __init__(self, request, interactive, display, checkpoint=None, on_control=None, profile=None, *, signal=None):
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
        self.signal = signal
        self.grant = None
        self.until = None
        self.share_until = None
        self._clock = None
        self.last_request = None
        self.pending = None
        self.released = None
        self.on_control = on_control
        self.refresh = checkpoint is not None or profile is not None
        self.snapshot = ""
        self._sequence = 0
        self._private = False
        self._pair = None
        self._set_local(self.refresh)

    @property
    def private_review(self):
        return bool(self.profile and self.pending and self.pending.owner)

    def profile_ping(self, private):
        # Only the broker gets the pairing material. An older bridge must
        # never advertise a named grant as a tenant-wide release.
        self.tick()
        self._private = private is True
        if not self._private:
            if self._pair:
                self._pause()
            elif self.private_review:
                self.pending = None
                self.display("Named sharing unavailable. Review cancelled. Local control is active.")
        reply = {"grant": "", "until": 0}
        if self.private_review:
            reply.update(pair=self.pending.owner, challenge=self.pending.challenge,
                         reviewUntil=self.pending.cutoff_ns // 1_000_000)
        elif self.grant and not self.paused:
            reply.update(grant=self.grant, until=self.until)
            if self._pair:
                reply.update(self._pair)
        return reply

    def _set_local(self, paused):
        self.paused = paused
        if self.on_control:
            self.on_control(paused)

    def _notify(self, event):
        # One-way host messages never consume an in-flight browser reply.
        if self.signal(event) is False:
            raise BrokenPipeError()

    def _pause(self):
        previous = self.grant
        self.paused = True
        self._pair = None
        self.grant = self.until = self.share_until = None
        self.pending = None
        self.refresh = True
        self.snapshot = ""
        try:
            if previous:
                self._notify({"profile": "revoke", "grant": previous})
        finally:
            self._set_local(True)
        if self.interactive:
            resume = "/share to review sharing again" if self.profile else "/resume to allow new requests"
            self.display("Local control. Hex cannot inspect or act. Enter inspect for the current page, "
                         f"/help for commands or {resume}. Do not enter secrets.")

    def _release(self, minutes=None, pair=None):
        if self.profile:
            if not callable(self.signal):
                self.display("Sharing unavailable. The browser remains under local control.")
                return
            start, wall = self._clock
            self.released = wall // 1_000_000
            self.grant = secrets.token_hex(12)
            self.until = self.released + minutes * 60_000
            self.share_until = start + minutes * 60
            self._pair = pair
            try:
                self._notify({"profile": "grant", "grant": self.grant, "started": self.released, "until": self.until})
            except BaseException:
                self._pair = None
                self.grant = self.until = self.share_until = None
                raise
            # A blocked write or machine sleep can consume the whole grant.
            self.tick()
            if self.grant is None:
                return
        else:
            self.released = time.time_ns() // 1_000_000
        self.last_request = self.released
        self.snapshot = ""
        try:
            self._set_local(False)
        except BaseException:
            self._pause()
            raise
        if self.profile:
            scope = f"Requested for {pair['owner']}, subject to code verification" if pair else "Sharing"
            self.display(f"{scope} for up to {self._remaining()}. Choose the device again in chat and approve a "
                         "new inspection. Use /status for time left or /takeover to stop sharing.")
        else:
            self.display("Local control ended. Hex needs a new approved inspection to continue.")

    def tick(self):
        # Wall time includes sleep on platforms whose monotonic clock stops.
        if not self.profile or (self.grant is None and self.pending is None):
            return
        previous, stamp = self._clock
        now, wall = self._clock = (monotonic(), time.time_ns())
        rollback = now < previous or wall < stamp
        if self.pending:
            if rollback or now >= self.pending.deadline or wall >= self.pending.cutoff_ns:
                self.pending = None
        elif rollback or now >= self.share_until or wall >= self.until * 1_000_000:
            self._pause()
            self.display("Profile sharing expired. Local control is active.")

    def _remaining(self):
        now, wall = self._clock
        seconds = math.ceil(min(self.share_until - now, (self.until * 1_000_000 - wall) / 1_000_000_000))
        return f"{seconds // 60:02d}:{seconds % 60:02d}"

    def _status(self, pending=None):
        if self.paused:
            notice = f"Review for {pending.owner} cancelled. " if pending and pending.owner else ""
            self.display(f"{self.profile}\nLocal control. {notice}Use /share to review access.")
            return
        scope = f"Named access for {self._pair['owner']} after code verification" if self._pair else "Sharing"
        limits = " " + _NAMED_LIMITS if self._pair else ""
        self.display(f"{self.profile}\n{scope} · {self._remaining()} remaining. "
                     f"Use /takeover to stop sharing.{limits}")

    def interrupt(self, line):
        # An agent action owns the adapter reply. Never issue a nested request.
        if not self.interactive:
            return
        self.tick()
        if line == "/takeover":
            self._pause()
            self.display("An action already in progress may finish. Wait for it before entering inspect.")
        elif self.profile and line == "/status":
            self._status()
        else:
            self.display("Wait for the current action to finish or use /takeover to return to local control.")

    def _fresh_request(self, message):
        # The broker stamps each approved request with its Unix millisecond ID.
        issued = message.get("id")
        expires = message.get("expires")
        now = (self._clock[1] if self.profile else time.time_ns()) // 1_000_000
        if (not isinstance(issued, str) or not re.fullmatch(r"[1-9][0-9]{0,19}", issued)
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
        if not self.profile and not self.paused and command == "handoff":
            self._pause()
        if self.paused:
            return {"text": "@handoff" if self.interactive else "@handoff-offline"}
        grant = self.grant
        if self.profile and (not grant or message.get("grant") != grant):
            return {"text": "@handoff"}
        snapshot = message.get("snapshot", "")
        if not isinstance(command, str) or not isinstance(snapshot, str) or command.startswith("/"):
            return {"text": "Unsupported browser request."}
        if self.profile:
            if command in ("inspect", "observe", "handoff"):
                if snapshot:
                    return {"text": "Unsupported browser request."}
            elif not _profile_action(command):
                return {"text": "Unsupported browser request."}
        if command not in ("inspect", "observe", "handoff"):
            if self.refresh or (self.profile and snapshot != self.snapshot):
                return {"text": "Use inspect before acting on the current page."}
        if (self.refresh or self.profile) and not self._fresh_request(message):
            return {"text": "Request expired or queued before release. Request a new inspection."}
        if command == "handoff":
            self._pause()
            return {"text": "@handoff"}
        # Only the terminal can speak the host protocol. Never forward additional
        # broker fields or return adapter metadata, even on an invalid reply.
        request = {"input": command, "snapshot": snapshot}
        if self.profile:
            expires = message["expires"]
            now, wall = self._clock
            deadline = now + (expires * 1_000_000 - wall) / 1_000_000_000
            request.update(grant=grant, expires=expires)
        text = _reply_text(self.request(request))
        # Consume the sequence even on a late reply. Check both clocks
        # after parsing so validation cannot extend the release deadline.
        if self.profile:
            text = self._profile_reply(text)
        self.tick()
        if self.paused or grant != self.grant or (self.profile and (
                self._clock[0] >= deadline or self._clock[1] >= expires * 1_000_000)):
            self.snapshot = ""
            self.refresh = True
            return {"text": "@handoff"}
        if not self.profile and _snapshot(text):
            self.refresh = False
        return {"text": text}

    def _profile_reply(self, text):
        # A local inspection and a new grant both use the same adapter
        # sequence. Errors invalidate targets without resetting this bound.
        sequence = _profile_sequence(text)
        if sequence <= self._sequence:
            self.snapshot = ""
            self.refresh = True
            return text if text in _PROFILE_ERRORS else _UNAVAILABLE
        self._sequence = sequence
        self.snapshot = f"s{sequence}"
        self.refresh = self.paused
        return text

    def _profile_command(self, line, pending):
        share = re.fullmatch(r"/share(?: ([1-5])(?: ([a-z0-9_-]{2,40}))?)?", line)
        if share or line == "/save-exit":
            action = "share" if share else "save-exit"
            minutes = int(share[1] or "5") if share else None
            owner = challenge = ""
            confirmation = f"/confirm {action}"
            if share:
                duration = "1 minute" if minutes == 1 else f"{minutes} minutes"
                if share[2]:
                    if not self._private:
                        self.display("Named sharing requires a compatible broker. Local control is active.")
                        return
                    owner, challenge = share[2], secrets.token_hex(12)
                    confirmation += " CODE"
                    warning = (f"Request access for administrator {owner} for up to {duration}. "
                               "Ask them to open + → Computer, refresh and read the pairing code there. "
                               "Verify their identity. Enter the 16 lowercase hex characters only in this "
                               f"terminal. Keep the code out of chat. {_NAMED_LIMITS}")
                else:
                    warning = (f"For up to {duration}, all tenant administrators and the selected model can see "
                               "authenticated page content.")
                warning += (" Hex can perform approved actions as the signed-in account. "
                            "Use /takeover to stop sharing. An action in progress may finish.")
            else:
                warning = ("Close the browser and save this profile locally, including sign-ins and site "
                           "data. Ctrl+C exits without saving changes. Site actions cannot be undone here.")
            self.display(f"{self.profile}\n{warning}\nType {confirmation} within 60 seconds. "
                         "Any other input cancels this review.")
            now, wall = self._clock = (monotonic(), time.time_ns())
            self.pending = _ProfileReview(action, minutes, now + 60, wall + 60_000_000_000, owner, challenge)
        elif line == "/cancel":
            self.display("Review cancelled.")
        elif line.startswith("/confirm "):
            if pending and pending.owner:
                code = re.fullmatch(r"/confirm share ([a-f0-9]{16})", line)
                if self._private and code:
                    self._release(pending.minutes, {"owner": pending.owner, "challenge": pending.challenge,
                                                    "pin": code[1]})
                else:
                    self.display("Named review cancelled. Request a new pairing code.")
            elif not pending or line != "/confirm " + pending.action:
                self.display("No matching review. Request a new profile review.")
            elif pending.action == "save-exit":
                return "save-exit"
            else:
                self._release(pending.minutes)
        else:
            self.display("Use /share or /share N (1–5 whole minutes) to review profile access, "
                         "/status for time left or /save-exit to review saving and closing.")

    def _show(self, result):
        text = _reply_text(result)
        if self.profile:
            text = self._profile_reply(text)
        else:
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
        elif self.profile and line == "/status":
            self._status(pending)
            return
        elif not self.paused:
            if self.profile:
                self.display("Use /status for time left or /takeover to stop sharing before a new review.")
            else:
                self.display("Type /takeover to pause Hex before its next action.")
            return
        elif line == "/resume" and not self.profile:
            self._release()
            return
        elif line == "/help":
            self.display("inspect · open https://… · click @e1 · fill @e1 sample text · check @e1 · "
                         "uncheck @e1 · select @e1 label · press Enter/Tab/Escape · scroll up/down")
            if self.profile:
                self.display("Review /share (5 minutes) or /share N (1–5 whole minutes), then /confirm share. "
                             "Use /status for time left, /takeover to stop sharing or /save-exit to save and close. "
                             "Use /cancel to discard a review. Ctrl+C exits without saving changes.")
                if self._private:
                    self.display("For one administrator, review /share N USER and enter /confirm share CODE.")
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
        if self.profile and not _profile_action(line):
            self.display("Unsupported browser command. Use /help.")
            return
        self._show(self.request({"input": line, "snapshot": self.snapshot}))

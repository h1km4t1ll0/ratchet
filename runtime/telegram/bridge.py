"""One live account, one approved private chat, no persistent transcript."""

from dataclasses import dataclass, field
import re
import secrets
import time
import unicodedata
from uuid import uuid4

from .identity import _positive, _private, _sender, consistent_batch, direct_command, reply_target
from .notice import alert_notice
from .reply_text import public_site, short_answer
from .transport import Backoff, Disconnected, Unavailable


SESSION_SECONDS = 12 * 3600
CONTROL_PRIORITY = {"/status": 1, "/resume": 2, "/pause": 3}


@dataclass
class Receipt:
    card: str
    date: int
    buttons: tuple[str, str]
    target: dict | None
    rated: bool = False
    presses: set[str] = field(default_factory=set)


def _keyboard(row, buttons):
    useful, skip = buttons
    return {"inline_keyboard": [
        [{"text": "Read on " + row["site"], "url": row["url"]}],
        [{"text": "Useful", "callback_data": useful}, {"text": "Not for me", "callback_data": skip}],
    ]}


def _safe_link(site, url):
    if (not isinstance(url, str) or not isinstance(site, str) or len(url) > 1024 or len(site) > 80
            or not url.startswith("https://" + site + "/")):
        return False
    path = url[len("https://" + site):]
    if site == "news.ycombinator.com":
        return bool(re.fullmatch(r"/item\?id=[1-9][0-9]{0,18}", path))
    if site == "news.google.com":
        return bool(re.fullmatch(r"/rss/articles/[A-Za-z0-9_-]+", path))
    if site in ("en.wikipedia.org", "ru.wikipedia.org"):
        return bool(re.fullmatch(r"/\?curid=[1-9][0-9]{0,18}", path))
    if site == "auto.drom.ru":
        return bool(re.fullmatch(r"(/[a-z0-9_-]{1,60}){3}/[1-9][0-9]{4,14}\.html", path))
    return bool(public_site(site)
                and re.fullmatch(r"/[A-Za-z0-9._~!$&'()*+,=:/%-]*", path)
                and not re.search(r"/(\.{1,2}|admin|logout|login|unsubscribe|delete|checkout|cart|wp-admin)(/|$)"
                                  r"|%(0[0-9a-f]|1[0-9a-f]|2[ef]|5c|7f)", path, re.I))


def _publishable(card):
    title = card.get("title")
    return (isinstance(title, str) and 0 < len(title.strip()) <= 280 and len(title) <= 280
            and not any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in title)
            and _safe_link(card.get("site"), card.get("url")))


class Bridge:
    def __init__(self, account, telegram, bot_id, user, clock=time.time, report=print, *, allow_replies=False):
        if not _positive(user) or not _positive(bot_id) or user == bot_id or user >= 2**52:
            raise Disconnected("Expected a single numeric Telegram user ID.")
        self.account, self.telegram = account, telegram
        self.bot_id, self.user = bot_id, user
        self.clock, self.report = clock, report
        self.started = int(clock())
        self.code = secrets.token_urlsafe(16)
        self.linked = self.stopped = self.paused = False
        self.paired_at = self.link_id = 0
        self.last_pause = (0, 0)
        self.offset = 0
        self.since = 0
        self.sent = set()
        self.receipts = {}
        self.uncertain = {}
        self.allow_replies = allow_replies is True
        self.message_ids = set()

    def _check_session(self):
        if self.clock() - self.started >= SESSION_SECONDS:
            raise Disconnected("This Ratchet session has ended.")

    def _send(self, text, *, control_at=None, **fields):
        self._check_session()
        ack = self.telegram.call("sendMessage", chat_id=self.user, text=text, protect_content=True,
                                 link_preview_options={"is_disabled": True}, **fields)
        if not _private(ack, self.user) or not _sender(ack.get("from"), self.bot_id, True):
            raise Disconnected("Unexpected Telegram receipt.")
        if self.stopped:
            return ack
        if ack["message_id"] in self.message_ids:
            raise Disconnected("Duplicate Telegram receipt.")
        if control_at is not None:
            if (ack["date"] < control_at or "reply_markup" in ack or "reply_to_message" in ack):
                raise Disconnected("Unexpected alert notice receipt.")
        if self.allow_replies or control_at is not None:
            if (ack.get("text") != text or not self.paired_at <= ack["date"] <= self.clock() + 15
                    or "reply_markup" in ack and ack["reply_markup"] != fields.get("reply_markup")):
                raise Disconnected("Unexpected Telegram delivery details.")
            if "reply_to_message" in ack:
                original = ack["reply_to_message"]
                if (not _private(original, self.user) or not _sender(original.get("from"), self.user)
                        or original["message_id"] != fields.get("reply_parameters", {}).get("message_id")):
                    raise Disconnected("Unexpected Telegram reply target.")
        self.message_ids.add(ack["message_id"])
        return ack

    def _command(self, update):
        text = direct_command(update, self.user)
        if text and self.started <= update["message"]["date"] <= self.clock() + 15:
            return text
        return ""

    def _link(self, message_id):
        # Snapshot before sending. A fresh process never replays old cards
        # or accepts the previous process's buttons.
        rows = self.account.read()
        if self.clock() - self.started >= 300:
            raise Disconnected("Pairing expired.")
        self.since = int(self.clock() * 1000)
        self.paired_at = self.since // 1000
        self.link_id = message_id
        self.sent = {row["id"] for row in rows}
        self.code = ""
        notice = ("Linked to Hex. New titles and links will arrive here. Send each command on its own.\n"
                  "/pause to silence alerts, /resume for new results only, "
                  "/status to check this session or /stop to disconnect.")
        if self.allow_replies:
            notice += ("\nReply to a result within one hour. Try “why”, “less like this” or a car budget. "
                       "Hex saves your text and can update ratings or searches. Full answers stay in From Hex.")
        try:
            self._send(notice)
        except (Unavailable, Backoff):
            raise Disconnected("Pairing could not be confirmed. Start a fresh session.") from None
        if self.clock() - self.started >= 300:
            raise Disconnected("Pairing expired.")
        self.linked = True
        self.report("Linked. Waiting for new Hex results.")

    def _answer(self, query_id, text):
        self._check_session()
        try:
            self.telegram.call("answerCallbackQuery", callback_query_id=query_id, text=text)
        except Unavailable:
            self.report("Telegram did not confirm the button notification. Check From Hex.")
        return True

    def _vote(self, query) -> bool:
        """Return true after interacting with the account or Telegram."""
        if (not isinstance(query, dict) or not _sender(query.get("from"), self.user)
                or not isinstance(query.get("id"), str) or not 1 <= len(query["id"]) <= 128):
            return False
        message = query.get("message")
        if not _private(message, self.user) or not _sender(message.get("from"), self.bot_id, True):
            return False
        key = message["message_id"]
        receipt = self.receipts.get(key)
        token = query.get("data")
        if (not receipt or receipt.rated or message["date"] != receipt.date or not 0 <= self.clock() - receipt.date <= 3600
                or token not in receipt.buttons):
            return self._answer(query["id"], "That button is no longer active.")
        if query["id"] in receipt.presses:
            return False
        receipt.presses.add(query["id"])
        value = 1 if token == receipt.buttons[0] else -1
        identifier = receipt.card

        def current():
            return next((row["vote"] for row in self.account.read() if row["id"] == identifier), None)

        try:
            status = current()
            self._check_session()
            if not 0 <= self.clock() - receipt.date <= 3600:
                return self._answer(query["id"], "That button is no longer active.")
            if status == 0:
                try:
                    self.account.vote(identifier, value)
                    status = value
                except Unavailable:
                    # An interrupted response may follow a committed vote.
                    # Never issue another write without a new button press.
                    status = current()
        except Unavailable:
            status = 0
        if status == 0:
            return self._answer(query["id"], "Could not confirm. Check From Hex before trying again.")
        receipt.rated = True
        text = "Rating saved." if status == value else "Already rated or removed in Hex."
        return self._answer(query["id"], text)

    def _reply(self, update) -> bool:
        """Return true once a private reply attempt has started."""
        target = reply_target(update, self.user, self.bot_id)
        if target is None:
            return False
        receipt = self.receipts.get(target["message_id"])
        message = update["message"]
        key = message["message_id"]
        if (not receipt or not receipt.target or key in self.message_ids
                or target["date"] != receipt.date or message["date"] < receipt.date):
            return False
        snapshot = receipt.target
        if (target["text"] != "New from Hex\n" + snapshot["title"]
                or "reply_markup" in target and target["reply_markup"] != _keyboard(snapshot, receipt.buttons)):
            return False
        text = message["text"].strip()

        def active():
            self._check_session()
            now = self.clock()
            return (self.linked and 0 <= now - receipt.date <= 3600
                    and -15 <= now - message["date"] <= 120)

        def check(row):
            if not active() or any(row.get(k) != v for k, v in snapshot.items()):
                raise Unavailable()

        if not active():
            return False
        # The same Telegram message can arrive under another update ID.
        # Consume it before the first request, including on ambiguous failure.
        self.message_ids.add(key)
        try:
            answer = self.account.reply(receipt.card, text, str(uuid4()), check)
        except Unavailable:
            receipt.target = None
            if not active():
                return True
            self.account.read()  # Recheck the owner even before a generic notice.
            status = "Could not confirm your reply. Continue in From Hex."
        else:
            if answer is None:
                receipt.target = None
                status = "Reply not sent. The result is unavailable or full. Check From Hex."
            else:
                status = short_answer(answer, snapshot["site"])

        if not active():
            receipt.target = None
            return True
        try:
            self._send(status, reply_parameters={"message_id": key})
        except (Unavailable, Backoff) as error:
            # A user who missed the status might repeat the same text as a new message.
            receipt.target = None
            self.report("Telegram did not confirm the reply notification. Continue in From Hex.")
            if isinstance(error, Backoff):
                raise
        return True

    def _refresh(self):
        rows = self.account.read()
        self._check_session()
        live = {row["id"] for row in rows}
        self.uncertain = {key: when for key, when in self.uncertain.items() if key in live}
        self.receipts = {key: receipt for key, receipt in self.receipts.items()
                         if receipt.card in live and self.clock() - receipt.date <= 3600
                         and (not receipt.rated or receipt.target)}
        if self.paused:
            self.sent.update(live)
        return rows

    def _deliver(self):
        rows = self._refresh()
        if self.paused:
            return
        for row in sorted(rows, key=lambda entry: entry["created"]):
            key = row["id"]
            if (key in self.sent or key in self.uncertain or row["vote"] or row["seen"]
                    or row["created"] < self.since or not _publishable(row)):
                continue
            buttons = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
            try:
                reply = self._send("New from Hex\n" + row["title"], reply_markup=_keyboard(row, buttons))
            except Unavailable:
                self.uncertain[key] = int(self.clock())
                self.report("Delivery unconfirmed. Check Telegram. Send /retry there to retry uncertain deliveries.")
                return
            target = None
            if self.allow_replies:
                target = {k: row.get(k) for k in ("id", "item", "created", "title", "site", "url")}
            self.sent.add(key)
            self.receipts[reply["message_id"]] = Receipt(key, reply["date"], buttons, target)
            return  # Poll for withdrawal again before the next delivery.

    def _control(self, updates):
        """Consume every command before other actions can block, even in an unordered poll."""
        selected, requested, retry_at = "", 0, 0
        now = self.clock()
        for update in updates:
            if update["update_id"] < self.offset:
                continue
            command = direct_command(update, self.user)
            if command not in CONTROL_PRIORITY and command != "/retry":
                continue
            message = update["message"]
            key, date = message["message_id"], message["date"]
            if key in self.message_ids:
                continue
            # A rejected or superseded command cannot become valid on redelivery.
            self.message_ids.add(key)
            # Reject retained commands even on same-second re-pairing
            # or when Telegram's clock is slightly ahead of ours.
            if key <= self.link_id or date < self.paired_at or not -15 <= now - date <= 120:
                continue
            if command == "/retry":
                retry_at = max(retry_at, date)
                continue
            pause_date, pause_id = self.last_pause
            if command == "/resume" and (date < pause_date or key <= pause_id):
                continue
            if command == "/pause":
                self.last_pause = max(date, pause_date), max(key, pause_id)
            if (CONTROL_PRIORITY[command], date) > (CONTROL_PRIORITY.get(selected, 0), requested):
                selected, requested = command, date
        if selected == "/pause":
            self.paused = True
            self.sent.update(self.uncertain)
            self.uncertain.clear()
        elif retry_at and not self.paused:
            self.uncertain = {key: when for key, when in self.uncertain.items() if when > retry_at}
        return selected, requested

    def _notify(self, command, requested):
        self._refresh()  # Check the owner and snapshot anything queued before resuming.
        if self.clock() - requested > 120:
            return
        resume = command == "/resume" and self.paused
        text = alert_notice(command, self.paused, self.allow_replies,
                            self.started + SESSION_SECONDS - self.clock())
        try:
            self._send(text, control_at=requested)
        except (Unavailable, Backoff) as error:
            self.report("Alert notice unconfirmed. Use /status to check this session.")
            if isinstance(error, Backoff):
                raise
            return
        self._check_session()
        if resume:
            if self.clock() - requested > 120:
                self.report("Resume confirmation arrived too late. Alerts stay paused. Check /status.")
                return
            # Drop even late arrivals from before the acknowledged resume.
            self.since = int(self.clock() * 1000) + 1
            self.paused = False

    def tick(self):
        if self.stopped:
            return
        self._check_session()
        if not self.linked and self.clock() - self.started >= 300:
            raise Disconnected("Pairing expired.")
        updates = self.telegram.call("getUpdates", offset=self.offset, timeout=8, limit=50,
                                     allowed_updates=["message", "callback_query"])
        self._check_session()
        if not isinstance(updates, list) or len(updates) > 50:
            raise Unavailable()
        # Validate a direct revocation independently. A malformed neighbor
        # must not trap a valid /stop behind an endlessly retried poll.
        if any(self._command(item) == "/stop" and item["update_id"] >= self.offset
               and item["message"]["message_id"] > self.link_id for item in updates):
            was_linked = self.linked
            self.linked, self.stopped, self.paused = False, True, False
            self.receipts.clear()
            self.sent.clear()
            self.uncertain.clear()
            self.message_ids.clear()
            self.code = ""
            if was_linked:
                self._send("Hex disconnected. Existing messages remain in Telegram.")
            return
        fresh = []
        cursor = self.offset
        for update in updates:
            if not isinstance(update, dict) or not _positive(update.get("update_id")):
                raise Unavailable()
            if update["update_id"] >= cursor:
                cursor = update["update_id"] + 1
                fresh.append(update)
        if not consistent_batch(updates, self.user):
            raise Disconnected("Conflicting Telegram updates. Start a fresh session.")
        control, requested = self._control(updates) if self.linked else ("", 0)
        interacted = False
        for item in fresh:
            self._check_session()
            # Leave subsequent updates pending if a request is interrupted.
            self.offset = item["update_id"] + 1
            if not self.linked:
                if direct_command(item, self.user):
                    self.message_ids.add(item["message"]["message_id"])
                if self._command(item) == "/link " + self.code:
                    self._link(item["message"]["message_id"])
                    control, requested = self._control(updates)
                continue
            if item.keys() == {"update_id", "callback_query"}:
                interacted = self._vote(item["callback_query"]) or interacted
            elif self.allow_replies:
                interacted = self._reply(item) or interacted
        if control:
            self._check_session()
            self._notify(control, requested)
        elif self.linked and (self.paused or len(updates) < 50):
            self._check_session()
            # A pause or stop may have arrived while a reply or rating
            # was in flight. Poll for it before sending another title.
            if self.paused or not interacted:
                self._deliver()

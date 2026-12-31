"""One live account, one approved private chat, no persistent transcript."""

from dataclasses import dataclass
import re
import secrets
import time
import unicodedata

from .transport import Backoff, Disconnected, Unavailable


@dataclass(frozen=True)
class Receipt:
    card: str
    date: int
    useful: str
    skip: str


def _positive(value):
    return type(value) is int and value > 0


def _sender(sender, identity, bot=False):
    return (isinstance(sender, dict) and _positive(sender.get("id")) and sender["id"] == identity
            and sender.get("is_bot") is bot)


def _private(message, user):
    if not isinstance(message, dict) or any(key in message for key in (
        "sender_chat", "forward_origin", "forward_from", "forward_sender_name", "forward_date", "via_bot",
        "business_connection_id", "sender_business_bot", "guest_bot_caller_user", "guest_bot_caller_chat",
        "write_access_allowed", "direct_messages_topic", "is_automatic_forward", "edit_date",
    )):
        return False
    chat = message.get("chat")
    return (isinstance(chat, dict) and chat.get("type") == "private" and _positive(chat.get("id"))
            and chat["id"] == user and _positive(message.get("message_id")) and _positive(message.get("date")))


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
    return bool(re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}", site)
                and not re.search(r"\.(local|localdomain|internal|lan|home|invalid|localhost|test|example|onion|arpa|corp|intranet)$", site)
                and re.fullmatch(r"/[A-Za-z0-9._~!$&'()*+,=:/%-]*", path)
                and not re.search(r"/(\.{1,2}|admin|logout|login|unsubscribe|delete|checkout|cart|wp-admin)(/|$)"
                                  r"|%(0[0-9a-f]|1[0-9a-f]|2[ef]|5c|7f)", path, re.I))


def _publishable(card):
    title = card.get("title")
    return (isinstance(title, str) and 0 < len(title.strip()) <= 280 and len(title) <= 280
            and not any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in title)
            and _safe_link(card.get("site"), card.get("url")))


class Bridge:
    def __init__(self, account, telegram, bot_id, user, clock=time.time, report=print):
        if not _positive(user) or not _positive(bot_id) or user == bot_id or user >= 2**52:
            raise Disconnected("Expected a single numeric Telegram user ID.")
        self.account, self.telegram = account, telegram
        self.bot_id, self.user = bot_id, user
        self.clock, self.report = clock, report
        self.started = int(clock())
        self.code = secrets.token_urlsafe(16)
        self.linked = self.stopped = False
        self.offset = 0
        self.since = 0
        self.sent = set()
        self.receipts = {}
        self.uncertain = {}

    def _check_session(self):
        if self.clock() - self.started >= 12 * 3600:
            raise Disconnected("This Ratchet session has ended.")

    def _send(self, text, **fields):
        self._check_session()
        return self.telegram.call("sendMessage", chat_id=self.user, text=text, protect_content=True,
                                  link_preview_options={"is_disabled": True}, **fields)

    def _command(self, update):
        message = update.get("message")
        if (not _private(message, self.user) or not _sender(message.get("from"), self.user)
                or not self.started <= message["date"] <= self.clock() + 15):
            return ""
        return message.get("text")

    def _link(self):
        # Snapshot before sending. A fresh process never replays old cards
        # or accepts the previous process's buttons.
        rows = self.account.read()
        if self.clock() - self.started >= 300:
            raise Disconnected("Pairing expired.")
        self.since = int(self.clock() * 1000)
        self.sent = {row["id"] for row in rows}
        self.code = ""
        try:
            ack = self._send("Linked to Hex. New titles and links will arrive here. Use /stop to disconnect.")
        except (Unavailable, Backoff):
            raise Disconnected("Pairing could not be confirmed. Start a fresh session.") from None
        if not _private(ack, self.user) or not _sender(ack.get("from"), self.bot_id, True):
            raise Disconnected("Unexpected pairing receipt.")
        self.linked = True
        self.report("Linked. Waiting for new Hex results.")

    def _answer(self, query_id, text):
        self._check_session()
        try:
            self.telegram.call("answerCallbackQuery", callback_query_id=query_id, text=text)
        except Unavailable:
            self.report("Telegram did not confirm the button notification. Check From Hex.")

    def _vote(self, query):
        if (not isinstance(query, dict) or not _sender(query.get("from"), self.user)
                or not isinstance(query.get("id"), str) or not 1 <= len(query["id"]) <= 128):
            return
        message = query.get("message")
        if not _private(message, self.user) or not _sender(message.get("from"), self.bot_id, True):
            return
        key = message["message_id"]
        receipt = self.receipts.get(key)
        token = query.get("data")
        if (not receipt or message["date"] != receipt.date or not 0 <= self.clock() - receipt.date <= 3600
                or token not in (receipt.useful, receipt.skip)):
            return self._answer(query["id"], "That button is no longer active.")
        value = 1 if token == receipt.useful else -1
        identifier = receipt.card

        def current():
            return next((row["vote"] for row in self.account.read() if row["id"] == identifier), None)

        try:
            status = current()
            self._check_session()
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
        del self.receipts[key]
        text = "Rating saved." if status == value else "Already rated or removed in Hex."
        self._answer(query["id"], text)

    def _deliver(self):
        rows = self.account.read()
        live = {row["id"] for row in rows}
        self.uncertain = {key: when for key, when in self.uncertain.items() if key in live}
        self.receipts = {key: receipt for key, receipt in self.receipts.items()
                         if receipt.card in live and self.clock() - receipt.date <= 3600}
        for row in sorted(rows, key=lambda entry: entry["created"]):
            key = row["id"]
            if (key in self.sent or key in self.uncertain or row["vote"] or row["seen"]
                    or row["created"] < self.since or not _publishable(row)):
                continue
            useful, skip = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
            buttons = [[{"text": "Read on " + row["site"], "url": row["url"]}],
                       [{"text": "Useful", "callback_data": useful}, {"text": "Not for me", "callback_data": skip}]]
            try:
                reply = self._send("New from Hex\n" + row["title"], reply_markup={"inline_keyboard": buttons})
            except Unavailable:
                self.uncertain[key] = int(self.clock())
                self.report("Delivery unconfirmed. Check Telegram. Send /retry there to retry uncertain deliveries.")
                return
            if (not _private(reply, self.user) or not _sender(reply.get("from"), self.bot_id, True)
                    or reply["message_id"] in self.receipts):
                raise Disconnected("Unexpected message receipt.")
            self.sent.add(key)
            self.receipts[reply["message_id"]] = Receipt(key, reply["date"], useful, skip)
            return  # Poll for withdrawal again before the next delivery.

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
        fresh = []
        cursor = self.offset
        for update in updates:
            if not isinstance(update, dict) or not _positive(update.get("update_id")):
                raise Unavailable()
            if update["update_id"] >= cursor:
                cursor = update["update_id"] + 1
                fresh.append(update)
        # A revocation beats every action in the same response, even if
        # Telegram queued another command or a rating immediately before it.
        if any(self._command(item) == "/stop" for item in fresh):
            was_linked = self.linked
            self.linked, self.stopped = False, True
            self.receipts.clear()
            self.code = ""
            if was_linked:
                self._send("Hex disconnected. Existing messages remain in Telegram.")
            return
        for item in fresh:
            # Leave subsequent updates pending if a request is interrupted.
            self.offset = item["update_id"] + 1
            command = self._command(item)
            if not self.linked:
                if command == "/link " + self.code:
                    self._link()
                continue
            if command == "/retry":
                requested = item["message"]["date"]
                if self.clock() - requested <= 120:
                    self.uncertain = {key: when for key, when in self.uncertain.items() if when > requested}
            elif "callback_query" in item:
                self._vote(item["callback_query"])
        if self.linked and len(updates) < 50:
            self._deliver()

"""Private, read-only IMAP adapter. No user-supplied host or mailbox names."""

from datetime import timezone
from email.errors import MessageError
from email.header import decode_header
from email.parser import HeaderParser
from email.utils import parseaddr, parsedate_to_datetime
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import imaplib
import json
import re
import ssl
import threading
import time
import unicodedata


PROVIDERS = {
    "gmail": ("imap.gmail.com", {"gmail.com", "googlemail.com"}),
    "icloud": ("imap.mail.me.com", {"icloud.com", "me.com", "mac.com"}),
    "yandex": ("imap.yandex.com", {"yandex.ru", "yandex.com", "yandex.by", "yandex.kz",
                                   "yandex.ua", "yandex.uz", "ya.ru"}),
}
HEADER_LIMIT = 16384
# A partial fetch also bounds a compliant provider's response on the wire.
# UID and FLAGS let us exclude a message that changed after the search.
FETCH = f"(UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE)]<0.{HEADER_LIMIT}>)"
FIELDS = re.compile(rb"BODY\[HEADER\.FIELDS \(([^)]*)\)\](?:<0>)?", re.I)


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def credentials(raw):
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    if not isinstance(data, dict) or set(data) != {"provider", "address", "password"}:
        raise ValueError
    if not all(isinstance(value, str) for value in data.values()):
        raise ValueError
    provider, address, password = data["provider"], data["address"], data["password"]
    if provider not in PROVIDERS or not address.isascii() or address.count("@") != 1:
        raise ValueError
    address = address.lower()
    user, domain = address.split("@")
    if (domain not in PROVIDERS[provider][1] or ".." in user or user.endswith(".")
            or not re.fullmatch(r"[a-z0-9][a-z0-9_.+-]{0,63}", user)):
        raise ValueError
    if len(password) > 128:
        raise ValueError
    password = password.replace(" ", "")
    if not re.fullmatch(r"[!-~]{12,128}", password):
        raise ValueError
    return provider, address, password


class Mailbox(imaplib.IMAP4_SSL):
    """Cap literals before imaplib allocates them, including unsolicited data."""

    def __init__(self, host):
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        self.deadline = time.monotonic() + 30
        self.remaining = 512 * 1024
        super().__init__(host, 993, ssl_context=context, timeout=7)

    def limit(self, size):
        self.remaining -= size
        if self.remaining < 0 or time.monotonic() >= self.deadline:
            raise self.abort("Mailbox response exceeded limits")

    def read(self, size):
        if not 0 <= size <= HEADER_LIMIT:
            raise self.abort("Oversized literal")
        self.limit(size)
        return super().read(size)

    def readline(self):
        line = super().readline()
        self.limit(len(line))
        return line

    def __exit__(self, kind, value, trace):
        if kind is not None:
            # An aborted literal can leave the protocol out of sync.
            # Close the socket without trying to parse another response.
            self.shutdown()
            return
        super().__exit__(kind, value, trace)

    # imaplib keeps a short history even with debug output switched off.
    # LOGIN must never go into that history or diagnostics.
    def _log(self, *args):
        pass

    def _mesg(self, *args):
        pass


def plain(value, limit):
    value = unicodedata.normalize("NFKC", value)
    value = "".join(" " if unicodedata.category(c).startswith("C") else c for c in value)
    value = re.sub(r"<[^<>]*>", " ", value)
    value = re.sub(r"(?i)(?:[a-z][a-z0-9+.-]{0,19}:/{1,2}|mailto:|javascript:|data:|www\.)\S+", " ", value)
    value = re.sub(r"(?i)(?<![\w@.-])(?:[\w-]+\.)+[a-z]{2,24}\b\S*", " ", value)
    return " ".join(value.replace("<", " ").replace(">", " ").split())[:limit].strip()


def decoded(value):
    chunks = []
    for part, charset in decode_header(value):
        if isinstance(part, bytes):
            codec = (charset or "utf-8").lower()
            if not re.fullmatch(r"utf-?8|us-ascii|ascii|iso-8859-\d{1,2}|(?:windows-|cp)125\d|koi8-[ru]|gb18030|big5|shift_jis", codec):
                codec = "utf-8"
            try:
                part = part.decode(codec, "replace")
            except LookupError:
                part = part.decode("utf-8", "replace")
        chunks.append(part)
    return "".join(chunks)


def timestamp(value):
    try:
        date = parsedate_to_datetime(value)
        if date.tzinfo is None:
            date = date.replace(tzinfo=timezone.utc)
        return date.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    except (ValueError, TypeError, OverflowError, IndexError):
        return ""


def envelope(payload):
    if not payload or len(payload) > HEADER_LIMIT:
        return None
    # A truncated header block, unexpected field or trailing body makes
    # the whole row unusable. Never interpret mail as HTML or instructions.
    text = payload.decode("utf-8", "replace").replace("\r\n", "\n")
    if "\r" in text or not text.endswith("\n\n") or "\n\n" in text[:-1]:
        return None
    headers = HeaderParser().parsestr(text)
    keys = [name.lower() for name in headers.keys()]
    if headers.defects or not keys or len(keys) != len(set(keys)) or set(keys) - {"subject", "from", "date"}:
        return None
    title = plain(decoded(headers.get("Subject", "")), 180)
    name, address = parseaddr(headers.get("From", ""))
    sender = plain(decoded(name), 100)
    # A display name can impersonate a different mailbox, even after MIME
    # decoding. Never present it as an address or truncate a domain suffix.
    if "@" in sender:
        sender = ""
    if (not sender and len(address) <= 100
            and re.fullmatch(r"[a-z0-9_.+%-]+@[a-z0-9.-]+", address, re.I | re.ASCII)):
        sender = address
    if not title and not sender:
        return None
    return {"title": title or "(No subject)", "sender": sender or "(Unknown sender)",
            "date": timestamp(headers.get("Date", ""))}


def number(value):
    if not isinstance(value, bytes) or not re.fullmatch(rb"[1-9]\d{0,9}", value) or int(value) > 4294967295:
        raise ValueError
    return int(value)


def selected(rows, uid):
    # UID and FLAGS can come before or after a literal. Do not mix in
    # untagged responses describing changes to a different message.
    for i, row in enumerate(rows):
        if not isinstance(row, tuple) or len(row) != 2 or i + 1 >= len(rows):
            continue
        prefix, payload = row
        trailer = rows[i + 1]
        fields = FIELDS.search(prefix)
        if not isinstance(trailer, bytes) or not fields:
            continue
        names = fields[1].upper().replace(b'"', b"").split()
        if sorted(names) != [b"DATE", b"FROM", b"SUBJECT"]:
            continue
        metadata = prefix + b" " + trailer
        ids = re.findall(rb"\bUID ([0-9]+)\b", metadata, re.I)
        flags = re.findall(rb"\bFLAGS \(([^)]*)\)", metadata, re.I)
        if ids != [str(uid).encode()] or len(flags) != 1:
            continue
        if set(flags[0].lower().split()) & {b"\\seen", b"\\deleted"}:
            continue
        match = re.search(rb"\{(\d+)\}$", prefix)
        if match and int(match.group(1)) == len(payload):
            return envelope(payload)
    return None


def ok(response):
    status, data = response
    if status != "OK":
        raise ValueError
    return data


def unread(provider, address, password):
    # A provider may echo credentials in its exception text. Discard that
    # text at the IMAP boundary before returning to the HTTP handler.
    try:
        return _snapshot(provider, address, password)
    except Exception:
        return None


def _snapshot(provider, address, password):
    host, _ = PROVIDERS[provider]
    user = address if provider == "gmail" else address.split("@", 1)[0]
    messages = []
    with Mailbox(host) as client:
        ok(client.login(user, password))
        ok(client.select("INBOX", readonly=True))  # EXAMINE, never SELECT or CLOSE
        code, values = client.response("UIDVALIDITY")
        if code != "UIDVALIDITY" or len(values) != 1:
            raise ValueError
        epoch = number(values[0])
        result, = ok(client.uid("SEARCH", None, "UNSEEN", "UNDELETED"))
        if not isinstance(result, bytes):
            raise ValueError
        ids = sorted({number(value) for value in result.split()}, reverse=True)
        for uid in ids[:5]:
            rows = ok(client.uid("FETCH", str(uid), FETCH))
            try:
                message = selected(rows, uid)
            except (ValueError, TypeError, LookupError, MessageError, RecursionError):
                continue
            if message:
                key = f"mail-v1\0{provider}\0{address}\0INBOX\0{epoch}\0{uid}"
                message["id"] = sha256(key.encode()).hexdigest()
                messages.append(message)
    return messages


class Server(ThreadingHTTPServer):
    busy = threading.Lock()

    def handle_error(self, request, client_address):
        pass  # No request or provider data in logs.


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def reply(self, status, result=None):
        data = json.dumps(result or {}, ensure_ascii=False, separators=(",", ":")).encode()
        self.close_connection = True
        self.send_response_only(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if getattr(self, "command", None) != "HEAD":
            self.wfile.write(data)

    def send_error(self, code, message=None, explain=None):
        self.reply(code)

    def exact(self, path):
        return self.path == path and self.requestline == f"{self.command} {path} {self.request_version}"

    def do_GET(self):
        self.reply(200 if self.exact("/health") else 404)

    def do_POST(self):
        if not self.exact("/unread"):
            return self.reply(404)
        for header in ("Transfer-Encoding", "Content-Encoding", "Cookie", "Origin", "Referer",
                       "Authorization", "Proxy-Authorization", "Expect", "Sec-Fetch-Site"):
            if header in self.headers:
                return self.reply(400)
        lengths = self.headers.get_all("Content-Length", [])
        types = self.headers.get_all("Content-Type", [])
        if (len(types) != 1 or not re.fullmatch(r"application/json(?:;\s*charset=utf-8)?", types[0], re.I)
                or len(lengths) != 1 or not re.fullmatch("[1-9][0-9]{0,3}", lengths[0])
                or int(lengths[0]) > 2048):
            return self.reply(400)
        try:
            raw = self.rfile.read(int(lengths[0]))
            if len(raw) != int(lengths[0]):
                return self.reply(400)
            auth = credentials(raw)
        except (ValueError, RecursionError, OSError):
            return self.reply(400)
        if not self.server.busy.acquire(blocking=False):
            return self.reply(503)
        try:
            messages = unread(*auth)
        finally:
            self.server.busy.release()
        if messages is None:
            return self.reply(502)
        self.reply(200, {"messages": messages})


if __name__ == "__main__":
    Server(("0.0.0.0", 8094), Handler).serve_forever()

"""Exercise the mail bridge against in-memory IMAP transcripts only."""

from contextlib import redirect_stderr, redirect_stdout
from http.client import HTTPConnection
import importlib.util
import io
import json
from pathlib import Path
import ssl
import threading
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "runtime/mail/bridge.py"
spec = importlib.util.spec_from_file_location("mail_bridge", path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

PASSWORD = "example-test-only"
ACCOUNT = dict(provider="gmail", address="fixture@gmail.com", password=PASSWORD)
ENCODED = b"Subject: =?utf-8?B?0J/RgNC40LLQtdGC?=\r\nFrom: Example <test@example.org>\r\n"
DATE = b"Date: Sat, 5 Apr 2025 09:00:00 +0300\r\n\r\n"


class Transcript:
    """Replace only the socket. Let imaplib own its buffers and file handles."""

    def __init__(self):
        self.opened = []
        self.commands = []
        self.closed = False
        self.login_failure = False
        self.epoch = b"17"
        self.ids = b"14 1 101 12 3 19 14 2"
        self.payload = ENCODED + DATE
        self.flags = {}
        self.buffer = b""

    def connect(self, client, timeout):
        self.opened.append((client.host, client.port, timeout, client.ssl_context))
        self.buffer = b"* OK fixture\r\n"
        self.closed = False
        return self

    def makefile(self, mode):
        if mode != "rb":
            raise AssertionError("Unexpected IMAP file mode")
        return self

    def sendall(self, data):
        tag, cmd = data.removesuffix(b"\r\n").split(b" ", 1)
        self.commands.append(cmd)
        if cmd == b"CAPABILITY":
            self.buffer += b"* CAPABILITY IMAP4rev1\r\n"
        elif cmd.startswith(b"LOGIN "):
            if self.login_failure:
                self.buffer += tag + b" NO " + PASSWORD.encode() + b"\r\n"
                return
        elif cmd == b"EXAMINE INBOX":
            self.buffer += b"* 130 EXISTS\r\n* OK [UIDVALIDITY " + self.epoch + b"] indexed\r\n"
        elif cmd == b"UID SEARCH UNSEEN UNDELETED":
            self.buffer += b"* SEARCH " + self.ids + b"\r\n"
        elif cmd.startswith(b"UID FETCH "):
            uid = cmd.split()[2]
            fields = b'BODY[HEADER.FIELDS ("FROM" "DATE" "SUBJECT")]<0>'
            flags = self.flags.get(uid, b"")
            self.buffer += (b"* 1 FETCH (" + fields + b" {" + str(len(self.payload)).encode() + b"}\r\n"
                            + self.payload + b" UID " + uid + b" FLAGS (" + flags + b"))\r\n")
        elif cmd == b"LOGOUT":
            self.buffer += b"* BYE goodbye\r\n"
        else:
            raise AssertionError("Unexpected IMAP command")
        self.buffer += tag + b" OK complete\r\n"

    def readline(self, limit):
        return self.read(min(limit, self.buffer.find(b"\n") + 1))

    def read(self, size):
        data, self.buffer = self.buffer[:size], self.buffer[size:]
        return data

    recv = read

    def close(self):
        self.closed = True

    def shutdown(self, _):
        pass


class MailBridge(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = bridge.Server(("127.0.0.1", 0), bridge.Handler)
        thread = threading.Thread(target=cls.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.server.shutdown)

    def setUp(self):
        self.imap = Transcript()

        def connect(client, timeout):
            return self.imap.connect(client, timeout)

        imap = patch.object(bridge.imaplib.IMAP4_SSL, "_create_socket", connect)
        imap.start()
        self.addCleanup(imap.stop)

    def request(self, data=ACCOUNT, method="POST", path="/unread", **headers):
        if not isinstance(data, bytes):
            data = json.dumps(data).encode()
        headers.setdefault("Content-Type", "application/json")
        http = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            http.request(method, path, body=data, headers=headers)
            response = http.getresponse()
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertEqual(response.getheader("Content-Type"), "application/json")
            body = response.read()
            self.assertNotIn(PASSWORD.encode(), body)
            self.assertNotIn(ACCOUNT["address"].encode(), body)
            return response.status, json.loads(body)
        finally:
            http.close()

    def messages(self, **fields):
        status, response = self.request(dict(ACCOUNT, **fields))
        self.assertEqual(status, 200)
        return response["messages"]

    def test_readonly_and_limits(self):
        self.imap.flags = {b"14": b"\\Seen", b"12": b"\\Deleted"}
        messages = self.messages()
        self.assertEqual(len(messages), 3)
        self.assertTrue(self.imap.closed)
        self.assertEqual(self.imap.commands, [
            b"CAPABILITY", b'LOGIN fixture@gmail.com "example-test-only"', b"EXAMINE INBOX",
            b"UID SEARCH UNSEEN UNDELETED",
            *(f"UID FETCH {uid} (UID FLAGS BODY.PEEK[HEADER.FIELDS (SUBJECT FROM DATE)]<0.16384>)".encode()
              for uid in (101, 19, 14, 12, 3)),
            b"LOGOUT",
        ])
        self.assertEqual(len({message["id"] for message in messages}), 3)
        for row in messages:
            self.assertEqual(set(row), {"id", "title", "sender", "date"})
            self.assertRegex(row["id"], "^[a-f0-9]{64}$")
            self.assertEqual(row["title"], "Привет")
            self.assertEqual(row["date"], "2025-04-05T06:00:00Z")
            self.assertEqual(row["sender"], "Example")

    def test_provider_tls_and_account_scope(self):
        self.imap.ids = b"32"
        for provider, domain, host in [
            ("gmail", "gmail.com", "imap.gmail.com"),
            ("icloud", "icloud.com", "imap.mail.me.com"),
            ("yandex", "ya.ru", "imap.yandex.com"),
        ]:
            self.imap.commands.clear()
            address = "fixture@" + domain
            self.messages(provider=provider, address=address)
            server, port, timeout, tls = self.imap.opened[-1]
            self.assertEqual((server, port), (host, 993))
            self.assertGreater(timeout, 0)
            self.assertTrue(tls.check_hostname)
            self.assertEqual(tls.verify_mode, ssl.CERT_REQUIRED)
            self.assertGreaterEqual(tls.minimum_version, ssl.TLSVersion.TLSv1_2)
            username = address if provider == "gmail" else "fixture"
            self.assertEqual(self.imap.commands[1].split()[1], username.encode())
        original = self.messages()
        self.assertEqual(original, self.messages())
        self.assertNotEqual(original, self.messages(address="other@gmail.com"))
        self.imap.epoch = b"18"
        self.assertNotEqual(original, self.messages())

    def test_no_mail_and_malformed_replies(self):
        self.imap.ids = b""
        self.assertEqual(self.messages(), [])
        self.assertFalse(any(command.startswith(b"UID FETCH ") for command in self.imap.commands))
        for bad in (b"0", b"4294967296", b"123 x"):
            self.imap.ids = bad
            self.assertEqual(self.request(), (502, {}))
        self.imap.ids = b"11"
        self.imap.epoch = b""
        self.assertEqual(self.request(), (502, {}))

    def test_grouped_app_password_and_five_distinct_uids(self):
        messages = self.messages(password="abcd efgh ijkl mnop")
        self.assertEqual(len(messages), 5)
        self.assertEqual(self.imap.commands[1], b'LOGIN fixture@gmail.com "abcdefghijklmnop"')
        self.assertEqual(len({message["id"] for message in messages}), 5)

    def test_bound_and_sanitize_headers(self):
        self.imap.ids = b"11"
        subject = "Meeting\u202e https://example.org/private <b>\u0000\n\t" + "☀" * 250
        self.imap.payload = ("Subject: " + subject + "\r\nFrom: " + "A" * 300
                             + " <other@example.org>\r\nDate: invalid\r\n\r\n").encode()
        row, = self.messages()
        self.assertEqual(row["title"], "Meeting " + "☀" * 172)
        self.assertEqual(row["sender"], "A" * 100)
        self.assertEqual(row["date"], "")
        self.imap.payload = b"From: person.test@example.org\r\n\r\n"
        row, = self.messages()
        self.assertEqual(row["sender"], "person.test@example.org")
        self.assertEqual(row["title"], "(No subject)")
        self.imap.payload = b"x" * (bridge.HEADER_LIMIT + 1)
        self.assertEqual(self.request(), (502, {}))

    def test_sender_preview_never_uses_an_address_from_a_display_name(self):
        self.imap.ids = b"11"
        at_limit = b"a" * 64 + b"@" + b"x" * 30 + b".test"
        for sender, expected in [
            (b'"Accounts orders@trusted.test" <sender@other.example>', "sender@other.example"),
            (b"=?utf-8?Q?orders=EF=BC=A0trusted=2Etest?= <sender@other.example>", "sender@other.example"),
            (b'"orders@trusted.test" <missing>', "(Unknown sender)"),
            (at_limit, at_limit.decode()),
            (at_limit + b".other", "(Unknown sender)"),
        ]:
            with self.subTest(sender=sender):
                self.imap.payload = b"Subject: Report\r\nFrom: " + sender + b"\r\n\r\n"
                row, = self.messages()
                self.assertEqual(row["sender"], expected)
                self.assertEqual(row["title"], "Report")

    def test_reject_extra_headers_and_ambiguous_data(self):
        for payload in [
            ENCODED + b"\r\nbody", ENCODED + b"Cc: hidden@example.org\r\n\r\n",
            ENCODED + b"Subject: second\r\n\r\n", ENCODED,
        ]:
            self.assertIsNone(bridge.envelope(payload))
        payload = ENCODED + DATE
        prefix = (b"1 (UID 42 FLAGS () BODY[HEADER.FIELDS (SUBJECT FROM DATE)]<0> {"
                  + str(len(payload)).encode() + b"}")
        self.assertIsNotNone(bridge.selected([(prefix, payload), b")"], 42))
        self.assertIsNone(bridge.selected([(prefix, payload), b")"], 41))
        self.assertIsNone(bridge.selected([(prefix, payload[:-2]), b")"], 42))
        self.assertIsNone(bridge.selected([(prefix.replace(b"DATE", b"CC"), payload), b")"], 42))

    def test_request_validation_and_health(self):
        self.assertEqual(self.request(b"", "GET", "/health"), (200, {}))
        self.assertEqual(self.request(path="/unread?q=1"), (404, {}))
        self.assertEqual(self.request(method="GET"), (404, {}))
        for data in [
            b"\xff", b"{}", b'{"address":"other",' + json.dumps(ACCOUNT)[1:].encode(), b"x" * 2049,
            [], dict(ACCOUNT, host="127.0.0.1"), dict(ACCOUNT, mailbox="Sent"), dict(ACCOUNT, provider="evil"),
            dict(ACCOUNT, address="fixture@ya.ru"), dict(ACCOUNT, address="fixture@gmail.com.example.org"),
            dict(ACCOUNT, address="fixture\r\n@example.org"), dict(ACCOUNT, address=["test"]),
            dict(ACCOUNT, password="short"), dict(ACCOUNT, password="x" * 129),
            dict(ACCOUNT, password=" " * 120 + PASSWORD),
            dict(ACCOUNT, password=PASSWORD + "\r\n"), dict(ACCOUNT, password=None),
        ]:
            self.assertEqual(self.request(data), (400, {}))
        for header in [{"Origin": "null"}, {"Authorization": "example"}, {"Cookie": "example"},
                       {"Content-Type": "text/plain"}, {"Content-Encoding": "gzip"}]:
            self.assertEqual(self.request(**header), (400, {}))
        self.assertEqual(self.imap.opened, [])

    def test_busy_and_failed_signin_do_not_leak(self):
        with self.server.busy:
            self.assertEqual(self.request(), (503, {}))
            self.assertEqual(self.request(b"", "GET", "/health"), (200, {}))
        self.imap.login_failure = True
        output = io.StringIO()
        with redirect_stderr(output), redirect_stdout(output):
            self.assertEqual(self.request(), (502, {}))
        self.assertEqual(output.getvalue(), "")
        self.assertFalse(any(command.startswith(b"EXAMINE") for command in self.imap.commands))
        self.assertTrue(self.imap.closed)


if __name__ == "__main__":
    unittest.main()

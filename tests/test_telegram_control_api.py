"""Private Telegram controls use authenticated Inbox reads, even while alerts are paused."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from itertools import cycle
import json
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.telegram.bridge import Bridge
from runtime.telegram.transport import Backoff, Disconnected, Ratchet, Telegram
from test_telegram import BOT, NOW, USER, card, command
from test_telegram_api import COOKIE, IDENTITY, OWNER, TOKEN, logged_in, response, success
from test_telegram_replies import ReplyBot


READ = [{"op": "me"}, dict(op="inbox", action="read", expected=OWNER)]


class ControlApiTests(TestCase):
    def setUp(self):
        connection = patch("runtime.telegram.transport.http.client.HTTPConnection")
        self.local = connection.start().return_value
        self.addCleanup(connection.stop)
        self.local.getresponse.side_effect = logged_in()
        account = Ratchet(7341, **OWNER)
        account.login("canary-password")

        self.output = StringIO()
        self.bot = ReplyBot()
        self.bot.call = Mock(wraps=self.bot.call)
        self.bridge = Bridge(account, self.bot, BOT, USER, clock=lambda: NOW, report=self.output.write,
                             allow_replies=True)
        self.code = self.bridge.code
        turn = dict(input="canary-input", answer="canary-answer", created=NOW * 1000 + 2)
        self.history = card(1, seen=True, title="canary-title", source="canary-chat", query="canary-search",
                            reason="canary-reason", replies=[turn])
        self.rows = [self.history]
        self.poll("/link " + self.code)

    def tearDown(self):
        trace = str(self.bot.call.call_args_list) + self.output.getvalue()
        for private in ("canary-", COOKIE, self.code, *OWNER.values(), self.history["id"], "example.org"):
            self.assertNotIn(private, trace)

    def poll(self, text=None, *, denied=None):
        self.local.request.reset_mock()
        self.local.getresponse.side_effect = denied or cycle([success(IDENTITY), success(dict(messages=self.rows))])
        seq = len(self.bot.offsets) + 1
        self.bot.updates = [command(text, seq)] if text else []
        sent = len(self.bot.sent)
        with redirect_stdout(self.output), redirect_stderr(self.output):
            if denied:
                with self.assertRaises(Disconnected) as stopped:
                    self.bridge.tick()
                self.output.write(str(stopped.exception))
            else:
                self.bridge.tick()
        calls = self.local.request.call_args_list
        self.assertTrue(calls)
        for request in calls:
            self.assertEqual(request.args[:2], ("POST", "/api"))
            self.assertEqual(request.args[3]["Cookie"], COOKIE)
            self.assertEqual(request.args[3]["X-Ratchet"], "1")
        expected = READ[:len(denied)] if denied else READ * (len(calls) // 2)
        self.assertEqual([json.loads(request.args[2]) for request in calls], expected)
        self.assertEqual(len(self.bot.sent) - sent, 1 if text and not denied else 0)
        self.assertFalse(self.bot.answers)

    def test_controls_and_quiet_polls_only_read_the_paired_account(self):
        self.poll("/status")
        self.poll("/pause")
        self.assertTrue(self.bridge.paused)
        self.rows.append(card(2, title="canary-new-result", replies=[]))
        self.poll()
        self.poll("/status")
        self.poll("/resume")
        self.assertFalse(self.bridge.paused)
        self.poll("/status")

    def test_changed_owner_blocks_pause_notice_before_inbox(self):
        self.poll("/pause", denied=[success(dict(IDENTITY, username="canary-other"))])

    def test_revoked_session_blocks_status_after_identity_check(self):
        self.poll("/status", denied=[success(IDENTITY), response({"error": "canary-error"}, status=401)])

    def test_withdrawn_consent_blocks_resume_notice(self):
        self.poll("/pause")
        self.poll("/resume", denied=[success(dict(IDENTITY, radarEnabled=False))])

    def test_paused_poll_still_detects_session_loss(self):
        self.poll("/pause")
        self.poll(denied=[success(dict(IDENTITY, authenticated=False))])


class RateLimitTests(TestCase):
    def send(self, **fields):
        with patch("runtime.telegram.transport.http.client.HTTPSConnection") as connection:
            payload = dict(parameters={"retry_after": 15}, **fields)
            connection.return_value.getresponse.return_value = response(payload, status=429)
            Telegram(TOKEN).call("sendMessage", chat_id=USER, text="Alerts paused.")

    def test_explicit_rate_limit_allows_backoff(self):
        for fields in ({}, dict(ok=False, error_code=429, description="Too Many Requests")):
            with self.assertRaises(Backoff) as retry:
                self.send(**fields)
            self.assertEqual(retry.exception.seconds, 15)

    def test_conflicting_rate_limit_cannot_trigger_automatic_redelivery(self):
        for fields in (dict(ok=True), dict(result={"message_id": 102}), dict(ok=False, result=None),
                       dict(error_code=403), dict(error_code=429.0), dict(ok=0)):
            with self.subTest(fields=fields):
                with self.assertRaises(Disconnected) as stopped:
                    self.send(description="canary-error", **fields)
                self.assertNotIn("canary-error", str(stopped.exception))

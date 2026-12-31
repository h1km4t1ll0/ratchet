"""Interrupted alert controls stay quiet until a fresh, acknowledged resume."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from unittest.mock import patch

from runtime.telegram.transport import Backoff, Disconnected, Unavailable
from test_telegram import CHAT, NOW, SENDER, USER, card, command
from test_telegram_replies import ReplyFixture


class ControlFailures(ReplyFixture):
    def setUp(self):
        super().setUp()
        self.output = StringIO()
        self.code = self.session.code
        self.poll(command("/link " + self.code))
        self.cards.append(card(1, title="canary-queued"))

    def poll(self, *updates):
        with redirect_stdout(self.output), redirect_stderr(self.output):
            super().poll(*updates)

    def tearDown(self):
        trace = self.output.getvalue() + str(self.session.report.call_args_list) + str(self.bot.sent)
        for private in (self.code, "canary-", "private turn", "family trip", "example.org",
                        "Backoff", "Unavailable", self.cards[0]["id"]):
            self.assertNotIn(private, trace)

    def attempt(self, text):
        if text == "/resume":
            self.poll(command("/pause", 2))
            self.assertTrue(self.session.paused)
        return command(text, 3)

    def check_recovery(self, failed):
        self.assertTrue(self.session.paused)
        sent = len(self.bot.sent)
        self.cards.append(card(2, title="canary-later", created=self.clock * 1000 + 1))
        self.poll()
        self.poll(dict(failed, update_id=4))
        self.poll(command("/retry", 5, date=self.clock))
        self.assertEqual(len(self.bot.sent), sent)
        self.poll(command("/status", 6, date=self.clock))
        self.assertEqual(len(self.bot.sent), sent + 1)
        self.assertIn("Alerts paused", self.bot.sent[-1]["text"])
        self.poll(command("/resume", 7, date=self.clock))
        self.assertFalse(self.session.paused)
        self.poll(command("/status", 8, date=self.clock))
        self.assertEqual(len(self.bot.sent), sent + 3)
        self.assertIn("Alerts active", self.bot.sent[-1]["text"])
        self.poll(command("/retry", 9, date=self.clock))
        self.poll()
        self.assertEqual(len(self.bot.sent), sent + 3)

    def lost_notice(self, text, failure):
        update = self.attempt(text)
        sent = len(self.bot.sent)
        self.bot.failure = failure
        if isinstance(failure, Backoff):
            with self.assertRaises(Backoff) as limited:
                self.poll(update)
            self.assertEqual(limited.exception.seconds, failure.seconds)
            self.clock += failure.seconds
            self.bot.date = self.clock
        else:
            self.poll(update)
        self.bot.failure = None
        self.assertEqual(len(self.bot.sent), sent + 1)
        self.assertNotIn("reply_markup", self.bot.sent[-1])
        self.check_recovery(update)

    def failed_read(self, text):
        update = self.attempt(text)
        sent = len(self.bot.sent)
        with patch.object(self.account, "read", side_effect=Unavailable("canary-inbox")):
            with self.assertRaises(Unavailable):
                self.poll(update)
        self.assertEqual(len(self.bot.sent), sent)
        self.check_recovery(update)

    def test_pause_notice_lost(self):
        self.lost_notice("/pause", Unavailable("canary-telegram"))

    def test_resume_notice_lost(self):
        self.lost_notice("/resume", Unavailable("canary-telegram"))

    def test_pause_notice_rate_limited(self):
        self.lost_notice("/pause", Backoff(10))

    def test_resume_notice_rate_limited(self):
        self.lost_notice("/resume", Backoff(10))

    def test_pause_read_failed(self):
        self.failed_read("/pause")

    def test_resume_read_failed(self):
        self.failed_read("/resume")


class ResumeReceipt(ReplyFixture):
    resume_at = NOW + 10

    def assert_rejected(self, enabled, change):
        self.bot.sent.clear()
        self.clock = self.bot.date = NOW
        self.start(enabled)
        self.poll(command("/link " + self.session.code))
        self.poll(command("/pause", 2))
        self.assertTrue(self.session.paused)
        self.clock = self.bot.date = self.resume_at
        original = self.bot.call

        def forged(method, **body):
            ack = original(method, **body)
            if method == "sendMessage":
                if change is None:
                    del ack["text"]
                else:
                    ack.update(change)
            return ack

        with patch.object(self.bot, "call", side_effect=forged):
            with self.assertRaises(Disconnected):
                self.poll(command("/resume", 3, date=self.clock))
        self.assertTrue(self.session.paused)
        self.assertEqual(len(self.bot.sent), 3)
        self.assertIn("Resuming alerts.", self.bot.sent[-1]["text"])
        self.assertNotIn("Alerts active.", self.bot.sent[-1]["text"])

    def test_ambiguous_resume_receipt_cannot_reactivate_delivery(self):
        cases = {
            "missing text": None,
            "wrong text": {"text": "Other notice"},
            "reused pause notification": {"message_id": 102},
            "before resume": {"date": self.resume_at - 1},
            "in the future": {"date": self.resume_at + 16},
            "unexpected keyboard": {"reply_markup": {"inline_keyboard": []}},
            "other user": {"chat": dict(CHAT, id=USER + 1)},
            "other bot": {"from": dict(SENDER, id=USER + 1)},
        }
        for enabled in (False, True):
            for name, change in cases.items():
                with self.subTest(replies=enabled, receipt=name):
                    self.assert_rejected(enabled, change)

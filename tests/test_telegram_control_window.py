"""Private alert controls expire with the command, pairing and account session."""

from runtime.telegram.transport import Disconnected
from test_telegram import NOW, card, command
from test_telegram_replies import ReplyFixture


class ControlWindow(ReplyFixture):
    def advance(self, seconds):
        self.clock += seconds
        self.bot.date = self.clock

    def link(self):
        self.poll(command("/link " + self.session.code, date=self.clock))

    def pause(self):
        self.link()
        self.poll(command("/pause", 2, date=self.clock))
        self.assertTrue(self.session.paused)

    def test_unpaired_commands_never_read_or_notify(self):
        self.poll(command("/pause"), command("/status", 2), command("/resume", 3))
        self.assertFalse(self.session.linked)
        self.account.read.assert_not_called()
        self.assertFalse(self.bot.sent)

    def test_fresh_commands_sent_before_link_are_ignored_even_if_delivered_later(self):
        self.advance(5)
        self.link()
        self.poll(command("/pause", 2, date=NOW + 4), command("/status", 3, date=NOW + 4))
        self.assertFalse(self.session.paused)
        self.assertEqual(len(self.bot.sent), 1)
        self.poll(command("/pause", 4, date=self.clock))
        self.poll(command("/resume", 5, date=NOW + 4))
        self.assertTrue(self.session.paused)
        self.assertEqual(len(self.bot.sent), 2)

    def test_status_and_resume_accept_two_minutes_but_reject_older_or_future_commands(self):
        row = card(1)
        self.cards.append(row)
        self.pause()
        self.advance(125)
        for seq, name in ((3, "/status"), (6, "/resume")):
            before = len(self.bot.sent)
            self.poll(command(name, seq, date=self.clock - 121))
            self.poll(command(name, seq + 1, date=self.clock + 16))
            self.assertEqual(len(self.bot.sent), before)
            self.assertTrue(self.session.paused)
            self.poll(command(name, seq + 2, date=self.clock - 120))
            self.assertEqual(len(self.bot.sent), before + 1)
            self.assertEqual(self.session.paused, name == "/status")
        for field in ("title", "url", "id", "query", "source"):
            self.assertNotIn(row[field], str(self.bot.sent))

    def assert_revoked(self, *updates):
        before = len(self.bot.sent)
        self.account.read.reset_mock()
        self.account.read.side_effect = Disconnected()
        with self.assertRaises(Disconnected):
            self.poll(*updates)
        self.account.read.assert_called_once()
        self.assertEqual(len(self.bot.sent), before)

    def test_paused_poll_still_detects_revocation(self):
        self.pause()
        self.assert_revoked()

    def test_pause_checks_owner_before_notice(self):
        self.link()
        self.assert_revoked(command("/pause", 2))

    def test_status_checks_owner_before_notice(self):
        self.pause()
        self.assert_revoked(command("/status", 3))

    def test_resume_checks_owner_before_notice(self):
        self.pause()
        self.assert_revoked(command("/resume", 3))

    def test_paused_session_ends_at_twelve_hours(self):
        self.pause()
        self.advance(12 * 3600)
        self.account.read.reset_mock()
        with self.assertRaises(Disconnected):
            self.poll(command("/status", 3, date=self.clock))
        self.account.read.assert_not_called()
        self.assertEqual(len(self.bot.sent), 2)

    def test_expiry_during_resume_read_suppresses_notice(self):
        self.pause()
        self.advance(12 * 3600 - 1)

        def slow_read():
            self.advance(1)
            return self.cards

        self.account.read.reset_mock()
        self.account.read.side_effect = slow_read
        with self.assertRaises(Disconnected):
            self.poll(command("/resume", 3, date=self.clock))
        self.account.read.assert_called_once()
        self.assertEqual(len(self.bot.sent), 2)

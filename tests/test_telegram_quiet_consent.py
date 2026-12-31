"""Pausing automatic alerts preserves the original permissions and delivery deadline."""

from unittest.mock import Mock

from runtime.telegram.bridge import Bridge
from test_telegram import BOT, NOW, USER, callback, card, command
from test_telegram_replies import ReplyFixture, reply


class QuietConsent(ReplyFixture):
    def control(self, text, seq):
        before = len(self.bot.sent)
        self.poll(command(text, seq, message_id=200 + seq, date=self.clock))
        self.assertEqual(len(self.bot.sent), before + 1)
        return self.bot.sent[-1]["text"]

    def pause(self):
        alert = self.deliver()
        self.assertIn("Alerts paused.", self.control("/pause", 2))
        return alert["reply_markup"]["inline_keyboard"][-1][0]["callback_data"]

    def test_paused_alerts_still_allow_deliberate_ratings_and_replies(self):
        token = self.pause()
        self.cards.insert(0, card(2, title="Held result", replies=[]))
        self.poll(callback(token, seq=3))
        self.poll(reply(seq=4, message_id=204))
        self.account.vote.assert_called_once_with(self.cards[1]["id"], 1)
        self.account.reply.assert_called_once()
        self.assertEqual(self.account.reply.call_args.args[:2], (self.cards[1]["id"], "why"))
        self.assertEqual(self.bot.sent[-1]["reply_parameters"], {"message_id": 204})
        self.assertNotIn("Held result", str(self.bot.sent))

    def test_pause_and_resume_never_grant_reply_consent(self):
        self.start(enabled=False)
        token = self.pause()
        self.poll(reply(seq=3, message_id=203), callback(token, seq=4))
        self.account.vote.assert_called_once_with(self.cards[0]["id"], 1)
        self.assertIn("Replies off.", self.control("/status", 5))
        self.control("/resume", 6)
        self.poll(reply(seq=7, message_id=207))
        self.account.reply.assert_not_called()

    def fresh_reply(self, seq, text="why"):
        update = reply(text, seq=seq, message_id=200 + seq)
        update["message"]["date"] = self.clock
        return update

    def test_pause_does_not_freeze_the_receipt_deadline(self):
        token = self.pause()
        self.clock += 3601
        self.bot.date = self.clock
        self.poll(self.fresh_reply(3), callback(token, seq=4))
        self.account.reply.assert_not_called()
        self.account.vote.assert_not_called()

    def test_resume_preserves_but_does_not_renew_the_original_hour(self):
        token = self.pause()
        self.clock += 3599
        self.bot.date = self.clock
        self.assertIn("Resuming alerts.", self.control("/resume", 3))
        self.poll(self.fresh_reply(4))
        self.account.reply.assert_called_once()
        self.assertIn("example.org", self.bot.sent[-1]["text"])
        self.clock += 2
        self.bot.date = self.clock
        self.poll(self.fresh_reply(6, "less like this"), callback(token, seq=7))
        self.account.reply.assert_called_once()
        self.account.vote.assert_not_called()

    def test_pause_and_status_notices_cannot_receive_inbox_replies(self):
        self.deliver()
        for seq, name in ((2, "/pause"), (4, "/status")):
            notice = self.control(name, seq)
            update = reply(seq=seq + 1, message_id=201 + seq, text=notice)
            update["message"]["reply_to_message"]["message_id"] = 100 + len(self.bot.sent)
            self.poll(update)
            self.account.reply.assert_not_called()
        self.poll(reply(seq=6, message_id=206))
        self.account.reply.assert_called_once()

    def test_paused_button_expires_while_reading_the_inbox(self):
        token = self.pause()
        self.clock += 3599

        finished = self.clock + 2

        def slow_read():
            self.clock = finished
            return self.cards

        self.account.read.side_effect = slow_read
        self.poll(callback(token, seq=3))
        self.assertEqual(self.clock, NOW + 3601)
        self.account.vote.assert_not_called()
        self.assertNotIn("saved", str(self.bot.answers).lower())

    def test_restart_requires_fresh_pairing_and_skips_paused_backlog(self):
        old_code = self.session.code
        token = self.pause()
        self.cards.append(card(2, title="Queued while paused", replies=[]))
        self.poll()
        self.assertNotIn("Queued while paused", str(self.bot.sent))
        before = len(self.bot.sent)

        self.session = Bridge(self.account, self.bot, BOT, USER, clock=lambda: self.clock, report=Mock())
        self.poll(command("/link " + old_code, seq=3, message_id=203))
        self.assertFalse(self.session.linked)
        self.control("/link " + self.session.code, 4)
        status = self.control("/status", 5)
        self.assertIn("Alerts active.", status)
        self.assertIn("Replies off.", status)
        self.poll(callback(token, seq=6))
        self.account.vote.assert_not_called()

        self.cards.append(card(3, title="Fresh after restart", replies=[]))
        self.poll()
        alerts = [body["text"] for body in self.bot.sent[before:] if "reply_markup" in body]
        self.assertEqual(alerts, ["New from Hex\nFresh after restart"])
        update = reply(seq=7, message_id=207, text=alerts[0])
        update["message"]["reply_to_message"]["message_id"] = 100 + len(self.bot.sent)
        self.poll(update)
        self.account.reply.assert_not_called()

"""Recheck Telegram before publishing another title after a private interaction."""

from runtime.telegram.transport import Unavailable
from test_telegram import callback, card, command
from test_telegram_replies import ReplyFixture, reply


class PendingControl(ReplyFixture):
    def setUp(self):
        super().setUp()
        alert = self.deliver()
        self.token = alert["reply_markup"]["inline_keyboard"][-1][0]["callback_data"]

    def enqueue(self, text):
        self.cards.append(card(2, title="Queued privately", replies=[]))
        self.bot.updates = [command(text, 3, message_id=303)]

    def check_pause(self):
        self.assertNotIn("Queued privately", str(self.bot.sent))
        self.session.tick()
        self.assertTrue(self.session.paused)
        self.poll(command("/resume", 4, message_id=304))
        self.poll()
        self.assertFalse(self.session.paused)
        self.assertNotIn("Queued privately", str(self.bot.sent))

    def test_pause_arrives_during_reply(self):
        def answering(*args):
            self.enqueue("/pause")
            return self.answer(*args)

        self.account.reply.side_effect = answering
        self.poll(reply(message_id=202))
        self.check_pause()
        self.account.reply.assert_called_once()

    def test_stop_arrives_during_uncertain_reply(self):
        def interrupted(*args):
            self.enqueue("/stop")
            raise Unavailable()

        self.account.reply.side_effect = interrupted
        self.poll(reply(message_id=202))
        self.session.tick()
        self.assertTrue(self.session.stopped)
        self.assertNotIn("Queued privately", str(self.bot.sent))
        self.account.reply.assert_called_once()

    def test_pause_arrives_during_rating(self):
        self.account.vote.side_effect = lambda *_: self.enqueue("/pause")
        self.poll(callback(self.token, 2))
        self.check_pause()
        self.account.vote.assert_called_once()

    def test_uninterrupted_reply_defers_pending_title_for_one_poll_only(self):
        self.cards.append(card(2, title="Queued privately", replies=[]))
        self.poll(reply(message_id=202))
        self.assertNotIn("Queued privately", str(self.bot.sent))
        self.poll()
        self.poll()
        self.assertEqual(sum("Queued privately" in body["text"] for body in self.bot.sent), 1)


class PairingBoundary(ReplyFixture):
    def test_same_second_retry_predating_pairing_cannot_repeat_an_alert(self):
        old = command("/retry", seq=1, message_id=200)
        self.poll(command("/link " + self.session.code, seq=2, message_id=201))
        self.cards.append(card(1, replies=[]))
        self.bot.failure = Unavailable()
        self.poll()
        self.bot.failure = None
        self.poll(dict(old, update_id=3))
        self.assertEqual(len(self.bot.sent), 2)
        self.poll(command("/retry", 4, message_id=202))
        self.assertEqual(len(self.bot.sent), 3)

    def test_retained_retry_cannot_cross_pairing_when_telegram_clock_is_ahead(self):
        old = command("/retry", seq=1, message_id=200, date=self.clock + 2)
        self.bot.date = self.clock + 3
        self.poll(command("/link " + self.session.code, seq=2, message_id=201, date=self.bot.date))
        self.cards.append(card(1, replies=[]))
        self.bot.failure = Unavailable()
        self.poll()
        self.bot.failure = None
        self.poll(dict(old, update_id=3))
        self.assertEqual(len(self.bot.sent), 2)

    def test_stop_discards_uncertain_delivery_even_if_notice_is_lost(self):
        self.deliver()
        self.cards.append(card(2, replies=[]))
        self.bot.failure = Unavailable()
        self.poll()
        self.assertTrue(self.session.uncertain)
        with self.assertRaises(Unavailable):
            self.poll(command("/stop", seq=2))
        self.assertTrue(self.session.stopped)
        self.assertFalse(self.session.sent or self.session.uncertain or self.session.receipts)
        self.account.reset_mock()
        before = len(self.bot.sent)
        self.poll(command("/retry", seq=3), reply(seq=4))
        self.assertEqual(len(self.bot.sent), before)
        self.assertFalse(self.account.mock_calls)

    def test_retained_stop_cannot_disconnect_a_new_pairing_in_the_same_second(self):
        old = command("/stop", seq=1, message_id=200)
        self.poll(old)
        self.start()
        self.poll(command("/link " + self.session.code, seq=2, message_id=201))
        self.poll(dict(old, update_id=3))
        self.assertTrue(self.session.linked)
        self.assertFalse(self.session.stopped)
        self.poll(command("/stop", seq=4, message_id=202))
        self.assertTrue(self.session.stopped)

    def test_conflicting_resume_order_keeps_alerts_paused(self):
        self.bot.date = self.clock + 6
        self.poll(command("/link " + self.session.code, seq=1, message_id=200))
        self.poll(command("/pause", seq=2, message_id=202, date=self.clock + 6))
        self.bot.date += 1
        self.poll(command("/resume", seq=3, message_id=201, date=self.clock + 7))
        self.assertTrue(self.session.paused)
        self.poll(command("/resume", seq=4, message_id=203, date=self.clock + 7))
        self.assertFalse(self.session.paused)

"""Private replies must remain authorized through the Inbox write and Telegram status."""

from runtime.telegram.transport import Disconnected, Unavailable
from test_telegram import NOW, card, command
from test_telegram_replies import ReplyFixture, reply


class ReplyWindow(ReplyFixture):
    def delayed_delivery(self, seconds):
        self.poll(command("/link " + self.session.code))
        self.clock += seconds
        self.bot.date = self.clock
        self.cards.append(card(1, created=self.clock * 1000, replies=[]))
        self.poll()
        update = reply(date=self.clock)
        update["message"]["date"] = self.clock
        return update

    def test_pairing_ack_and_wrong_delivery_timestamp_are_not_targets(self):
        self.deliver()
        self.clock += 2
        for seq, change in enumerate(({"message_id": 101}, {"date": NOW + 1}), 2):
            update = reply(seq=seq, message_id=101 + seq)
            update["message"]["date"] = self.clock
            update["message"]["reply_to_message"].update(change)
            self.poll(update)
        self.account.reply.assert_not_called()
        self.assertEqual(len(self.bot.sent), 2)

    def test_update_must_follow_delivery_and_be_fresh(self):
        early = self.delayed_delivery(5)
        early["message"]["date"] -= 1
        future = reply(seq=3, message_id=104, date=self.clock)
        future["message"]["date"] = self.clock + 16
        self.poll(early, future)
        stale = reply(seq=4, message_id=105, date=self.clock)
        stale["message"]["date"] = self.clock
        self.clock += 121
        self.poll(stale)
        self.account.reply.assert_not_called()

    def test_fresh_update_cannot_revive_hour_old_delivery(self):
        self.deliver()
        self.clock += 3601
        update = reply()
        update["message"]["date"] = self.clock
        self.poll(update)
        self.account.reply.assert_not_called()

    def slow_read(self, identifier, text, nonce, check):
        self.clock += 2
        check(self.cards[0])
        self.fail("Expired reply reached the Inbox write")

    def slow_response(self, *args):
        result = self.answer(*args)
        self.clock += 2
        return result

    def test_update_expires_during_inbox_read_before_write(self):
        self.deliver()
        self.clock += 119
        self.account.reply.side_effect = self.slow_read
        self.poll(reply())
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 2)

    def test_delivery_expires_after_verification_before_status(self):
        self.deliver()
        self.clock += 3599
        update = reply()
        update["message"]["date"] = self.clock
        self.account.reply.side_effect = self.slow_response
        self.poll(update)
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 2)

    def test_session_expires_during_inbox_read_before_write(self):
        update = self.delayed_delivery(12 * 3600 - 1)
        self.account.reply.side_effect = self.slow_read
        with self.assertRaises(Disconnected):
            self.poll(update)
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 2)

    def test_session_expires_after_verification_before_status(self):
        update = self.delayed_delivery(12 * 3600 - 1)
        self.account.reply.side_effect = self.slow_response
        with self.assertRaises(Disconnected):
            self.poll(update)
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 2)

    def test_stop_overrides_earlier_reply_in_same_batch(self):
        self.deliver()
        self.poll(reply(), command("/stop", seq=3, message_id=104))
        self.assertTrue(self.session.stopped)
        self.account.reply.assert_not_called()
        self.assertEqual(len(self.bot.sent), 3)
        self.assertNotIn("reply_parameters", self.bot.sent[-1])

    def test_revoked_owner_blocks_telegram_status(self):
        self.deliver()
        self.account.reply.side_effect = Disconnected()
        with self.assertRaises(Disconnected):
            self.poll(reply())
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 2)

    def test_invalid_or_oversize_input_never_reaches_inbox(self):
        self.deliver()
        for seq, text in enumerate(("why\nsecret", "a" * 501), 2):
            self.poll(reply(text, seq=seq, message_id=101 + seq))
            self.assertNotIn(text, str(self.bot.sent[-1]["text"]))
        self.account.reply.assert_not_called()

    def test_no_generic_notice_if_access_is_lost_after_an_interrupted_reply(self):
        self.deliver()
        self.account.reply.side_effect = Unavailable()
        self.account.read.side_effect = Disconnected()
        with self.assertRaises(Disconnected):
            self.poll(reply())
        self.assertEqual(len(self.bot.sent), 2)

    def test_session_expires_while_telegram_accepts_status_before_next_inbox_read(self):
        update = self.delayed_delivery(12 * 3600 - 1)
        self.account.read.reset_mock()
        original = self.bot.call

        def slow_status(method, **body):
            ack = original(method, **body)
            if method == "sendMessage":
                self.clock += 2
            return ack

        self.bot.call = slow_status
        with self.assertRaises(Disconnected):
            self.poll(update)
        self.account.read.assert_not_called()

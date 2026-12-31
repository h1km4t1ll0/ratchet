"""A Telegram message authorizes at most one Inbox write, including after a lost response."""

from uuid import UUID

from runtime.telegram.transport import Unavailable
from test_telegram import card, command
from test_telegram_replies import ReplyFixture, reply


class ReplyReplay(ReplyFixture):
    def test_duplicates_in_batch_and_later_have_one_effect_per_message(self):
        self.deliver()
        self.poll(reply(), reply(), reply(seq=3))
        self.poll(reply(seq=4, message_id=105))
        self.poll(reply(seq=5), reply(seq=6, message_id=105))
        writes = self.account.reply.call_args_list
        self.assertEqual(len(writes), 2)
        self.assertEqual(len({UUID(call.args[2]) for call in writes}), 2)
        self.assertEqual([status["reply_parameters"]["message_id"] for status in self.bot.sent[2:]],
                         [103, 105])

    def test_restart_and_new_pairing_cannot_reactivate_old_delivery(self):
        self.deliver()
        self.start()
        self.poll(command("/link " + self.session.code, seq=2))
        self.cards.append(card(2, replies=[]))
        self.poll()
        new_delivery = 100 + len(self.bot.sent)
        self.poll(reply(seq=3, message_id=106))
        self.account.reply.assert_not_called()
        fresh = reply(seq=4, message_id=107)
        fresh["message"]["reply_to_message"]["message_id"] = new_delivery
        self.poll(fresh)
        self.account.reply.assert_called_once()
        self.assertEqual(self.account.reply.call_args.args[0], self.cards[1]["id"])

    def test_unconfirmed_write_never_retried_or_disclosed(self):
        self.deliver()
        self.account.reply.side_effect = Unavailable("private error")
        self.poll(reply("private question"))
        status = self.bot.sent[-1]
        self.assertEqual(status["reply_parameters"], {"message_id": 103})
        self.assertIn("confirm", status["text"].lower())
        self.assertIn("From Hex", status["text"])
        self.assertNotIn("private question", str(status))
        self.assertNotIn("private error", str(status))
        self.account.reply.side_effect = self.answer
        self.poll(command("/retry", seq=3, message_id=105))
        self.poll(reply("private question", seq=4))
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 3)

    def test_lost_telegram_status_does_not_repeat_saved_reply(self):
        self.deliver()
        self.bot.failure = Unavailable()
        self.poll(reply())
        self.bot.failure = None
        self.poll(reply(), reply(seq=3))
        self.poll(command("/retry", seq=4, message_id=105))
        self.poll()
        self.account.reply.assert_called_once()
        self.assertEqual(len(self.bot.sent), 3)

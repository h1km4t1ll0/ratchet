"""One private Telegram conversation. All updates are synthetic."""

from unittest import TestCase
from unittest.mock import Mock
from uuid import UUID

from runtime.telegram.bridge import Bridge
from test_telegram import BOT, CHAT, NOW, SENDER, USER, Bot, callback, card, command


def reply(question="why", seq=2, message_id=103, **target):
    original = {"date": NOW, "from": SENDER, "chat": CHAT, "message_id": 102, **target}
    return command(question, seq, message_id=message_id, reply_to_message=original)


class ReplyFixture(TestCase):
    def setUp(self):
        self.clock = NOW
        self.bot = Bot()
        self.account = Mock()
        self.cards = []
        self.account.read.side_effect = lambda: self.cards
        self.account.reply.side_effect = self.answer
        self.start()

    def start(self, enabled=True):
        self.session = Bridge(self.account, self.bot, BOT, USER, clock=lambda: self.clock, report=Mock(),
                              allow_replies=enabled)

    def poll(self, *updates):
        self.bot.updates = list(updates)
        self.session.tick()

    def deliver(self):
        self.poll(command("/link " + self.session.code))
        self.cards.append(card(1, replies=[]))
        self.poll()
        return self.bot.sent[-1]

    def answer(self, identifier, text, nonce, check):
        row = next(row for row in self.cards if row["id"] == identifier)
        check(row)
        return "You said “private turn”. I searched for “family trip” and found a match on example.org."


class PrivateReplies(ReplyFixture):
    def test_reply_to_specific_result_and_rating_button_remain_independent(self):
        outgoing = self.deliver()
        self.assertIn("reply", self.bot.sent[0]["text"].lower())
        self.cards.insert(0, card(2, replies=[]))
        self.poll()
        self.poll(reply(" Why? ", message_id=104, text="changed title"))
        self.account.reply.assert_not_called()
        self.poll(reply(" Why? ", seq=3, message_id=105, text=outgoing["text"]))
        self.account.reply.assert_called_once()
        identifier, text, nonce, _ = self.account.reply.call_args.args
        self.assertEqual((identifier, text), (self.cards[1]["id"], "Why?"))
        self.assertEqual(str(UUID(nonce)), nonce)
        status = self.bot.sent[-1]
        self.assertEqual(status["chat_id"], USER)
        self.assertTrue(status["protect_content"])
        self.assertTrue(status["link_preview_options"]["is_disabled"])
        self.assertEqual(status["reply_parameters"], {"message_id": 105})
        self.assertIn("example.org", status["text"])
        self.assertNotIn("private turn", str(status))
        self.assertNotIn("family trip", str(status))
        self.assertNotIn("Why?", str(status))
        self.assertNotIn("parse_mode", status)
        self.assertNotIn("reply_markup", status)
        token = outgoing["reply_markup"]["inline_keyboard"][-1][0]["callback_data"]
        self.poll(callback(token, seq=4))
        self.account.vote.assert_called_once_with(identifier, 1)
        self.poll(reply(seq=5, message_id=108))
        self.assertEqual(self.account.reply.call_count, 2)

    def test_without_consent_replies_have_no_effect(self):
        self.start(enabled=False)
        self.deliver()
        self.poll(reply())
        self.account.reply.assert_not_called()
        self.assertEqual(len(self.bot.sent), 2)
        self.assertNotIn("reply", self.bot.sent[0]["text"].lower())

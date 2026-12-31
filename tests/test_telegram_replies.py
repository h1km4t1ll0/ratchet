"""One private Telegram conversation. All updates are synthetic."""

from unittest import TestCase
from unittest.mock import Mock
from uuid import UUID

from runtime.telegram.bridge import Bridge
from runtime.telegram.transport import Disconnected
from test_telegram import BOT, CHAT, NOW, SENDER, USER, Bot, callback, card, command


def reply(question="why", seq=2, message_id=103, **target):
    original = {"date": NOW, "from": SENDER, "chat": CHAT, "message_id": 102,
                "text": "New from Hex\nWildlife photography", **target}
    return command(question, seq, message_id=message_id, reply_to_message=original)


class ReplyBot(Bot):
    """Include the text Telegram returns and give each outgoing message a unique ID."""

    def call(self, method, **body):
        result = super().call(method, **body)
        if method == "sendMessage":
            result["text"] = body["text"]
            result["has_protected_content"] = True
            if "reply_markup" in body:
                result["reply_markup"] = body["reply_markup"]
            if "reply_parameters" in body:
                key = body["reply_parameters"]["message_id"]
                result["message_id"] = key + 1
                result["reply_to_message"] = command("private", message_id=key)["message"]
        return result


class ReplyFixture(TestCase):
    def setUp(self):
        self.clock = NOW
        self.bot = ReplyBot()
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

    def test_only_complete_original_delivery_can_accept_text(self):
        self.deliver()
        self.cards.append(card(2, replies=[]))
        self.poll()
        incomplete = reply(message_id=104)
        del incomplete["message"]["reply_to_message"]["text"]
        self.poll(incomplete, reply(seq=3, message_id=105, reply_markup={"inline_keyboard": []}),
                  reply(seq=4, message_id=103))
        self.account.reply.assert_not_called()

    def test_mixed_link_update_cannot_pair(self):
        mixed = dict(command("/link " + self.session.code), edited_message={})
        self.poll(mixed)
        self.assertFalse(self.session.linked)
        self.assertEqual(self.bot.sent, [])

    def test_disagreeing_status_receipt_cannot_become_a_target(self):
        self.deliver()
        original = self.bot.call

        def collide(method, **body):
            ack = original(method, **body)
            if method == "sendMessage":
                ack["message_id"] = 102
            return ack

        self.bot.call = collide
        with self.assertRaises(Disconnected):
            self.poll(reply())
        self.account.reply.assert_called_once()

    def test_removed_or_full_result_reports_no_write_and_closes_replies(self):
        self.deliver()
        self.account.reply.side_effect = None
        self.account.reply.return_value = None
        self.poll(reply(), reply(seq=3, message_id=105))
        self.account.reply.assert_called_once()
        self.assertIn("not sent", self.bot.sent[-1]["text"])
        self.assertNotIn("saved", self.bot.sent[-1]["text"])

    def test_replaced_card_never_passes_the_write_guard(self):
        self.deliver()
        self.cards[0]["url"] = "https://example.org/stories/other"

        def attempt(identifier, text, nonce, check):
            check(self.cards[0])
            self.fail("A replacement card passed the delivery guard")

        self.account.reply.side_effect = attempt
        self.poll(reply())
        self.assertIn("Could not confirm", self.bot.sent[-1]["text"])

    def test_receipt_must_not_point_to_an_unrelated_private_message(self):
        self.deliver()
        original = self.bot.call

        def misdirect(method, **body):
            ack = original(method, **body)
            if method == "sendMessage":
                ack["reply_to_message"] = command("private", message_id=900)["message"]
            return ack

        self.bot.call = misdirect
        with self.assertRaises(Disconnected):
            self.poll(reply())
        self.account.reply.assert_called_once()

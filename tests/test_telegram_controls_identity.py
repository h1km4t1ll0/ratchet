"""Only a standalone command from the approved human can control the bridge."""

from itertools import count
import unittest

from runtime.telegram.identity import direct_command
from runtime.telegram.transport import Unavailable
from test_telegram import AUTHOR, CHAT, USER, card, command
from test_telegram_replies import ReplyFixture


class ControlIdentityTests(unittest.TestCase):
    def test_return_exact_command_with_or_without_telegram_entity(self):
        for text in ("/link Ab_c-19", "/retry", "/status", "/pause", "/resume", "/stop"):
            entity = dict(type="bot_command", offset=0, length=len(text.partition(" ")[0]))
            for fields in ({}, {"entities": []}, {"entities": [entity]}):
                with self.subTest(text=text, fields=fields):
                    self.assertEqual(direct_command(command(text, **fields), USER), text)

    def test_reject_wrong_author_chat_or_indirect_message(self):
        for fields in (
            {"from": dict(AUTHOR, id=1)}, {"from": dict(AUTHOR, is_bot=True)}, {"from": dict(AUTHOR, is_bot=0)},
            {"chat": dict(CHAT, type="group")}, {"chat": dict(CHAT, id=1)}, {"sender_chat": CHAT},
            {"business_connection_id": "id"}, {"sender_business_bot": {}}, {"via_bot": {}},
            {"forward_origin": {}}, {"forward_from_chat": CHAT}, {"edit_date": 42}, {"message_id": True},
            {"reply_to_message": {}}, {"external_reply": {}}, {"quote": {}}, {"caption": "story"},
        ):
            with self.subTest(fields=fields):
                self.assertEqual(direct_command(command("/retry", **fields), USER), "")

    def test_reject_mixed_and_malformed_updates(self):
        valid = command("/pause")
        for update in (None, {}, dict(valid, message=[]), dict(valid, update_id=True),
                       dict(valid, callback_query={}), dict(valid, edited_message={}),
                       dict(valid, business_message={}), command(None), command(" /pause"), command("why?")):
            with self.subTest(update=update):
                self.assertEqual(direct_command(update, USER), "")

    def test_reject_quoted_or_malformed_command_entities(self):
        entity = dict(type="bot_command", offset=0, length=5)
        for entities in (
            None, {}, [None], [entity, entity], [dict(entity, type="blockquote")],
            [dict(entity, type="expandable_blockquote")], [entity, dict(entity, type="bold")],
            [dict(entity, offset=False)], [dict(entity, offset=1)], [dict(entity, length=5.0)],
            [dict(entity, length=4)], [dict(entity, length=10)], [dict(entity, url="hidden")],
        ):
            with self.subTest(entities=entities):
                self.assertEqual(direct_command(command("/link code", entities=entities), USER), "")


class ControlIdentityPoll(ReplyFixture):
    def assert_ignored(self, text, paused):
        before = len(self.bot.sent)
        attempts = (
            {"quote": {"text": "quoted"}, "reply_to_message": command("quoted")["message"]},
            {"entities": [dict(type="blockquote", offset=0, length=len(text))]},
            {"forward_origin": {}}, {"edit_date": self.clock}, {"from": dict(AUTHOR, is_bot=True)},
            {"chat": dict(CHAT, type="group")}, {"from": dict(AUTHOR, id=USER + 1)},
        )
        updates = [command(text, next(self.seq), **fields) for fields in attempts]
        edited = command(text, next(self.seq), edit_date=self.clock)
        self.poll(*updates, dict(update_id=edited["update_id"], edited_message=edited["message"]))
        self.assertTrue(self.session.linked)
        self.assertFalse(self.session.stopped)
        self.assertEqual(self.session.paused, paused)
        self.assertEqual(len(self.bot.sent), before)
        self.account.reply.assert_not_called()

    def test_only_direct_controls_take_effect_with_or_without_replies(self):
        for enabled in (False, True):
            with self.subTest(replies=enabled):
                self.start(enabled)
                self.seq = count(1)
                self.cards.clear()
                link = dict(type="bot_command", offset=0, length=5)
                self.poll(command("/link " + self.session.code, next(self.seq), entities=[link]))
                self.cards.append(card(1))
                self.bot.failure = Unavailable()
                self.poll()
                self.bot.failure = None
                self.assert_ignored("/retry", False)
                before = len(self.bot.sent)
                self.poll(command("/retry", next(self.seq)))
                self.assertEqual(len(self.bot.sent), before + 1)
                self.assertIn("reply_markup", self.bot.sent[-1])
                self.assert_ignored("/pause", False)
                entity = dict(type="bot_command", offset=0, length=6)
                self.poll(command("/pause", next(self.seq), entities=[entity]))
                self.assertTrue(self.session.paused)
                for text in ("/resume", "/status", "/stop"):
                    self.assert_ignored(text, True)
                self.poll(command("/stop", next(self.seq), entities=[dict(type="bot_command", offset=0, length=5)]))
                self.assertTrue(self.session.stopped)

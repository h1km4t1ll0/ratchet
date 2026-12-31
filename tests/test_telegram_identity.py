"""Identity checks for private Telegram replies. All messages are synthetic."""

import unittest

from runtime.telegram.identity import reply_target


USER, BOT = 8_000_000_001, 7_000_000_002


def message(identifier, sender, bot):
    return {"message_id": identifier, "date": 1_800_000_000, "chat": {"type": "private", "id": USER},
            "from": {"id": sender, "is_bot": bot}}


def reply():
    target = dict(message(31, BOT, True), text="New from Hex\nPhotography", has_protected_content=True,
                  reply_markup={"inline_keyboard": []}, link_preview_options={"is_disabled": True})
    incoming = dict(message(32, USER, False), text="Why this story?", reply_to_message=target,
                    entities=[{"type": "bold", "offset": 0, "length": 3}])
    return dict(update_id=720, message=incoming)


class ReplyIdentityTests(unittest.TestCase):
    def test_return_exact_bot_message_from_private_reply(self):
        update = reply()
        self.assertIs(reply_target(update, USER, BOT), update["message"]["reply_to_message"])
        self.assertIsNone(reply_target(update, USER + 1, BOT))
        self.assertIsNone(reply_target(update, USER, BOT + 1))

    def test_requires_an_actual_reply_to_a_text_delivery(self):
        update = reply()
        target = update["message"].pop("reply_to_message")
        self.assertIsNone(reply_target(update, USER, BOT))
        update["message"]["reply_to_message"] = target
        for invalid in (None, {}, " "):
            with self.subTest(text=invalid):
                target["text"] = invalid
                self.assertIsNone(reply_target(update, USER, BOT))

    def test_reject_ambiguous_or_malformed_update(self):
        for update in (None, {}, dict(reply(), message=[]), dict(reply(), update_id=True),
                       dict(reply(), callback_query={}), dict(reply(), edited_message={}),
                       dict(reply(), business_message={})):
            with self.subTest(update=update):
                self.assertIsNone(reply_target(update, USER, BOT))

    def test_reject_indirect_or_altered_messages_on_either_side(self):
        for side in ("incoming", "target"):
            for change in (
                {"from": {"is_bot": False, "id": USER + 1}}, {"from": {"is_bot": True, "id": BOT + 1}},
                {"from": {"is_bot": 0, "id": USER}}, {"from": {"is_bot": 1, "id": BOT}},
                {"chat": {"type": "group", "id": USER}}, {"chat": {"type": "private", "id": USER + 1}},
                {"date": False}, {"message_id": True}, {"edit_date": 42}, {"sender_chat": {}},
                {"forward_origin": {}}, {"forward_from_chat": {}}, {"forward_signature": None},
                {"via_bot": {}}, {"external_reply": {}}, {"business_connection_id": "id"},
                {"reply_to_story": {}}, {"is_automatic_forward": True}, {"photo": []},
            ):
                with self.subTest(side=side, change=change):
                    update = reply()
                    incoming = update["message"]
                    (incoming if side == "incoming" else incoming["reply_to_message"]).update(change)
                    self.assertIsNone(reply_target(update, USER, BOT))

    def test_reject_commands_non_text_and_missing_or_ambiguous_target(self):
        for change in (
            {"text": "  /retry"}, {"text": "/link@fixturebot fake"}, {"text": "please /stop"},
            {"entities": [{"type": "bold"}, {"type": "bot_command"}]}, {"entities": [None]},
            {"entities": {}}, {"text": None}, {"text": "\n "}, {"message_id": 31},
            {"reply_to_message": None}, {"reply_to_message": []}, {"caption": "unrelated"},
        ):
            with self.subTest(change=change):
                update = reply()
                update["message"].update(change)
                self.assertIsNone(reply_target(update, USER, BOT))

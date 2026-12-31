"""One private Drom adjustment through Bridge and Ratchet, entirely offline."""

import json
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import UUID, uuid4

from runtime.telegram.bridge import Bridge
from runtime.telegram.transport import Ratchet
from test_telegram import BOT, NOW, USER, Bot, card, command
from test_telegram_api import COOKIE, IDENTITY, OWNER, logged_in, success


class PrivateConversation(TestCase):
    @patch("runtime.telegram.transport.http.client.HTTPSConnection")
    @patch("runtime.telegram.transport.http.client.HTTPConnection")
    def test_budget_reply_changes_only_the_original_search(self, http, https):
        # Same watch, budget and local answer as mission_radar.py and src/radar/inbox.rt.
        listing = card(1, item=str(uuid4()), title="Toyota Camry, 2020 · 2 020 000 ₽",
                       site="auto.drom.ru", url="https://auto.drom.ru/moscow/toyota/camry/51000101.html",
                       source="По Camry бюджет до 2,5 млн в Москве", query="toyota camry до 2,5 млн в москве",
                       firstSource="Что думаешь про Toyota Camry?", context=["private interests"], replies=[])
        question = "дороговато, давай до двух"
        answer = "Обновил запрос на Дроме. Следующая подборка учтёт «toyota camry до 2000000 в москве»."
        inbox = dict(passive=False, revision=str(uuid4()), messages=[])
        revision = str(uuid4())
        writes = []
        local = http.return_value
        local.getresponse.side_effect = logged_in()
        account = Ratchet(7341, **OWNER)
        account.login("fixture-password")

        def respond():
            method, path, body, headers = local.request.call_args.args
            self.assertEqual((method, path, headers["Cookie"]), ("POST", "/api", COOKIE))
            request = json.loads(body)
            if request == {"op": "me"}:
                return success(IDENTITY)
            if request == dict(op="inbox", action="read", expected=OWNER):
                return success(inbox)
            nonce = str(UUID(request["nonce"]))
            self.assertEqual(request, dict(op="inbox", action="reply", expected=OWNER, revision=revision,
                                           id=listing["id"], input=question, nonce=nonce))
            writes.append(nonce)
            # inbox_read strips the nonce and keeps the original query on the delivered card.
            turn = dict(input=question, answer=answer, created=NOW * 1000 + 500)
            inbox["messages"][1] = dict(listing, seen=True, replies=[turn])
            inbox["revision"] = str(uuid4())
            return success(inbox)

        local.getresponse.side_effect = respond
        bot = Bot()
        send = bot.call
        receipts = []

        def telegram(method, **body):
            result = send(method, **body)
            if method == "sendMessage":
                result.update(message_id=(101, 102, 104)[len(receipts)], text=body["text"], has_protected_content=True)
                if "reply_markup" in body:
                    result["reply_markup"] = body["reply_markup"]
                receipts.append(result)
            return result

        bot.call = Mock(side_effect=telegram)
        bridge = Bridge(account, bot, BOT, USER, clock=lambda: NOW, report=Mock(), allow_replies=True)
        bot.updates = [command("/link " + bridge.code)]
        bridge.tick()
        inbox.update(revision=str(uuid4()), messages=[listing])
        bridge.tick()
        self.assertIn(listing["title"], bot.sent[1]["text"])
        self.assertEqual(bot.sent[1]["reply_markup"]["inline_keyboard"][0],
                         [dict(text="Read on auto.drom.ru", url=listing["url"])])

        # A newer result appeared in From Hex before the user replied to this delivery.
        inbox.update(revision=revision, messages=[card(2, seen=True, replies=[]), listing])
        bot.updates = [command(question, seq=2, message_id=103, reply_to_message=receipts[1])]
        bridge.tick()
        self.assertEqual(bot.sent[2], dict(chat_id=USER, text="Budget updated for the next Drom search.",
                                           protect_content=True, link_preview_options={"is_disabled": True},
                                           reply_parameters={"message_id": 103}))

        bot.updates = [command("почему?", seq=3, message_id=105, reply_to_message=receipts[2])]
        bridge.tick()
        self.assertEqual(len(writes), 1)
        self.assertEqual(len(bot.sent), 3)
        self.assertFalse(bot.answers)
        http.assert_called_with("127.0.0.1", 7341, timeout=8)
        https.assert_not_called()
        for private in (listing["query"], listing["source"], listing["firstSource"], listing["item"], listing["id"],
                        "private interests", question, "2000000", answer, writes[0], revision, COOKIE,
                        OWNER["username"], OWNER["tenant"], "fixture-password"):
            self.assertNotIn(private, str(bot.call.call_args_list))

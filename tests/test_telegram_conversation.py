"""One private Drom adjustment through Bridge and Ratchet, entirely offline."""

import json
from unittest import TestCase
from unittest.mock import Mock, patch
from uuid import UUID, uuid4

from runtime.telegram.bridge import Bridge
from runtime.telegram.transport import Ratchet, Telegram
from test_telegram import BOT, NOW, USER, card, command
from test_telegram_api import COOKIE, IDENTITY, OWNER, TOKEN, logged_in, response, success
from test_telegram_replies import ReplyBot


class PrivateConversation(TestCase):
    @patch("runtime.telegram.transport.http.client.HTTPSConnection")
    @patch("runtime.telegram.transport.http.client.HTTPConnection")
    def test_budget_and_follow_up_question_stay_with_the_original_delivery(self, http, https):
        # Same watch, budget and local answer as mission_radar.py and src/radar/inbox.rt.
        listing = card(1, item=str(uuid4()), title="Toyota Camry, 2020 · 2 020 000 ₽",
                       site="auto.drom.ru", url="https://auto.drom.ru/moscow/toyota/camry/51000101.html",
                       source="По Camry бюджет до 2,5 млн в Москве", query="toyota camry до 2,5 млн в москве",
                       firstSource="Что думаешь про Toyota Camry?", context=["private interests"], replies=[])
        question = "дороговато, давай до двух"
        answer = "Обновил запрос на Дроме. Следующая подборка учтёт «toyota camry до 2000000 в москве»."
        why = "почему?"
        explanation = (f"В твоих сообщениях было «{listing['firstSource']} · {listing['source']}». "
                       f"Я искал «{listing['query']}» и нашёл совпадение на auto.drom.ru.")
        exchanges = [(question, answer), (why, explanation)]
        inbox = dict(passive=False, revision=str(uuid4()), messages=[])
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
            text, result = exchanges[len(writes)]
            self.assertEqual(request, dict(op="inbox", action="reply", expected=OWNER, revision=inbox["revision"],
                                           id=listing["id"], input=text, nonce=nonce))
            writes.append(nonce)
            # inbox_read strips the nonce and keeps the original query on the delivered card.
            history = inbox["messages"][1]["replies"]
            turn = dict(input=text, answer=result, created=NOW * 1000 + 500 + len(history))
            inbox["messages"][1] = dict(listing, seen=True, replies=history + [turn])
            inbox["revision"] = str(uuid4())
            return success(inbox)

        local.getresponse.side_effect = respond
        bot = ReplyBot()
        receipts = []
        tls = https.return_value

        def telegram():
            method, path, body, headers = tls.request.call_args.args
            self.assertEqual((method, headers), ("POST", {"Content-Type": "application/json"}))
            route = path.removeprefix("/bot" + TOKEN + "/")
            result = bot.call(route, **json.loads(body))
            if route == "sendMessage":
                receipts.append(result)
            return response({"ok": True, "result": result})

        tls.getresponse.side_effect = telegram
        bridge = Bridge(account, Telegram(TOKEN), BOT, USER, clock=lambda: NOW, report=Mock(), allow_replies=True)
        bot.updates = [command("/link " + bridge.code)]
        bridge.tick()
        inbox.update(revision=str(uuid4()), messages=[listing])
        bridge.tick()
        self.assertIn(listing["title"], bot.sent[1]["text"])
        self.assertEqual(bot.sent[1]["reply_markup"]["inline_keyboard"][0],
                         [dict(text="Read on auto.drom.ru", url=listing["url"])])

        # A newer result appeared in From Hex before the user replied to this delivery.
        inbox.update(revision=str(uuid4()), messages=[card(2, seen=True, replies=[]), listing])
        bot.updates = [command(question, seq=2, message_id=103, reply_to_message=receipts[1])]
        bridge.tick()
        self.assertEqual(bot.sent[2], dict(chat_id=USER, text="Budget updated for the next Drom search.",
                                           protect_content=True, link_preview_options={"is_disabled": True},
                                           reply_parameters={"message_id": 103}))

        bot.updates = [command(why, seq=3, message_id=105, reply_to_message=receipts[2])]
        bridge.tick()
        self.assertEqual(len(writes), 1)
        self.assertEqual(len(bot.sent), 3)

        bot.updates = [command(why, seq=4, message_id=106, reply_to_message=receipts[1])]
        bridge.tick()
        self.assertEqual(len(set(writes)), 2)
        self.assertEqual(len(bot.sent), 4)
        self.assertEqual(bot.sent[3]["reply_parameters"], {"message_id": 106})
        self.assertIn("auto.drom.ru", bot.sent[3]["text"])
        self.assertIn("From Hex", bot.sent[3]["text"])
        self.assertFalse(bot.answers)
        http.assert_called_with("127.0.0.1", 7341, timeout=8)
        self.assertEqual(https.call_args.args, ("api.telegram.org",))
        self.assertNotIn(TOKEN, str(local.request.call_args_list))
        for private in (listing["query"], listing["source"], listing["firstSource"], listing["item"], listing["id"],
                        "private interests", question, "2000000", answer, why, explanation, *writes, COOKIE,
                        inbox["revision"], OWNER["username"], OWNER["tenant"], "fixture-password"):
            self.assertNotIn(private, str(tls.request.call_args_list))
            self.assertNotIn(private, str(bot.sent))

"""One private Telegram conversation. All endpoints are in-memory fakes."""

import unittest
from unittest.mock import Mock

from runtime.telegram.bridge import Bridge
from runtime.telegram.transport import Backoff, Disconnected, Unavailable


NOW = 1_800_000_000
USER = 8_000_000_001
BOT = 7_000_000_002
CHAT = {"id": USER, "type": "private"}
AUTHOR = {"id": USER, "is_bot": False}
SENDER = {"id": BOT, "is_bot": True}


def card(n, **fields):
    result = dict(id=f"00000000-0000-4000-8000-{n:012d}", vote=0, seen=False, title="Wildlife photography",
                  site="example.org", url="https://example.org/stories/1", created=NOW * 1000 + n,
                  source="private turn", query="family trip", reason="why", replies=["private answer"])
    result.update(fields)
    return result


def command(text, seq=1, **fields):
    message = {"date": NOW, "text": text, "from": AUTHOR, "chat": CHAT, "message_id": seq, **fields}
    return dict(update_id=seq, message=message)


def callback(token, seq=2, **fields):
    message = {"date": NOW, "from": SENDER, "chat": CHAT, "message_id": 102, **fields}
    return dict(update_id=seq, callback_query={"id": str(seq), "from": AUTHOR, "message": message, "data": token})


class Bot:
    def __init__(self):
        self.sent, self.answers, self.updates, self.offsets = [], [], [], []
        self.failure = None
        self.date = NOW

    def call(self, method, **body):
        if method == "getUpdates":
            self.offsets.append(body["offset"])
            self.batch, self.updates = self.updates, []
            return self.batch
        if method == "answerCallbackQuery":
            self.answers.append(body)
            return True
        if method != "sendMessage":
            raise AssertionError(method)
        self.sent.append(body)
        if self.failure:
            raise self.failure
        return {"chat": CHAT, "date": self.date, "from": SENDER, "message_id": 100 + len(self.sent),
                "text": body["text"]}


class TestBridge(unittest.TestCase):
    def setUp(self):
        self.clock = NOW
        self.bot = Bot()
        self.ratchet = Mock()
        self.cards = [card(1)]
        self.ratchet.read.side_effect = lambda: self.cards
        self.session = Bridge(self.ratchet, self.bot, BOT, USER, clock=lambda: self.clock, report=Mock())
        self.link = command("/link " + self.session.code)

    def poll(self, *updates):
        self.bot.updates = list(updates)
        self.session.tick()

    def deliver(self):
        self.poll(self.link)
        self.cards.append(card(2))
        self.poll()
        return self.bot.sent[-1]["reply_markup"]["inline_keyboard"][-1]

    def test_only_new_unread_results_and_minimal_disclosure(self):
        buttons = self.deliver()
        self.cards.extend([card(3, vote=1), card(4, seen=True), card(5, created=(NOW-60)*1000)])
        self.poll()
        self.assertEqual(len(self.bot.sent), 2)
        outgoing = self.bot.sent[-1]
        self.assertEqual(outgoing["chat_id"], USER)
        self.assertTrue(outgoing["protect_content"])
        self.assertTrue(outgoing["link_preview_options"]["is_disabled"])
        self.assertNotIn("parse_mode", outgoing)
        self.assertIn(self.cards[1]["title"], outgoing["text"])
        self.assertIn(self.cards[1]["url"], str(outgoing))
        for key in ["id", "query", "source", "reason", "replies"]:
            self.assertNotIn(str(self.cards[1][key]), str(outgoing))
        self.assertEqual(len(buttons), 2)
        self.assertNotEqual(buttons[0]["callback_data"], buttons[1]["callback_data"])
        self.assertTrue(all(1 <= len(b["callback_data"].encode()) <= 64 for b in buttons))

    def test_consent_rejects_spoofing_groups_stale_and_forwarded_codes(self):
        for seq, fields in enumerate([
            {"chat": {"type": "group", "id": USER}}, {"chat": dict(CHAT, id=1)},
            {"from": dict(AUTHOR, id=1)}, {"from": SENDER}, {"from": dict(AUTHOR, is_bot=True)},
            {"forward_origin": {}}, {"via_bot": SENDER}, {"date": NOW-5}, {"date": NOW+61},
            {"business_connection_id": "id"}, {"sender_chat": CHAT}, {"guest_bot_caller_user": AUTHOR},
        ], 1):
            self.poll(command(self.link["message"]["text"], seq, **fields))
        self.poll(command("/link wrong", 99), self.link)
        self.assertFalse(self.session.linked)
        self.assertFalse(self.bot.sent)
        self.ratchet.read.assert_not_called()
        self.clock += 301
        with self.assertRaises(Disconnected):
            self.poll(command(self.link["message"]["text"], 100, date=self.clock))

    def test_vote_binds_exact_chat_sender_message_date_and_one_time_choice(self):
        positive, negative = [b["callback_data"] for b in self.deliver()]
        for seq, fields in enumerate([
            {"chat": dict(CHAT, id=1)}, {"chat": dict(CHAT, type="group")}, {"message_id": 101},
            {"from": dict(SENDER, id=5)}, {"date": 0}, {"date": NOW-1}, {"forward_origin": {}},
        ], 2):
            self.poll(callback(positive, seq, **fields))
        spoof = callback(positive, 20)
        spoof["callback_query"]["from"] = dict(AUTHOR, id=2)
        self.poll(spoof, callback("invented", 21), callback(positive, 19))
        self.ratchet.vote.assert_not_called()
        self.poll(callback(negative, 22))
        self.assertIn("saved", self.bot.answers[-1]["text"].lower())
        self.poll(callback(positive, 22), callback(negative, 23), callback(positive, 24))
        self.ratchet.vote.assert_called_once_with(self.cards[1]["id"], -1)
        self.assertEqual(self.bot.offsets[-1], 23)

    def test_stale_expired_and_erased_card(self):
        token = self.deliver()[0]["callback_data"]
        self.cards[1]["vote"] = -1
        self.poll(callback(token))
        self.cards.pop()
        self.poll(callback(token, 3))
        self.clock += 3601
        self.cards.append(card(2))
        self.poll(callback(token, 4))
        self.ratchet.vote.assert_not_called()

    def test_expired_button_with_live_result(self):
        token = self.deliver()[0]["callback_data"]
        self.clock += 3601
        self.poll(callback(token))
        self.ratchet.vote.assert_not_called()

    def test_stop_overrides_delivery_and_buttons_in_batch(self):
        token = self.deliver()[0]["callback_data"]
        self.cards.append(card(3))
        self.poll(callback(token), command("/stop", 3))
        self.assertFalse(self.session.linked)
        self.assertTrue(self.session.stopped)
        self.assertNotIn("reply_markup", self.bot.sent[-1])
        self.ratchet.vote.assert_not_called()

    def near_expiry(self):
        self.poll(self.link)
        self.clock += 12 * 3600 - 1
        self.bot.date = self.clock
        self.cards.append(card(2, created=self.clock * 1000))

    def slow_read(self):
        self.clock += 1
        return self.cards

    def test_session_expires_during_long_poll_before_inbox_read(self):
        self.near_expiry()
        self.ratchet.read.reset_mock()

        def slow_poll(method, **body):
            self.assertEqual(method, "getUpdates")
            self.clock += 1
            return []

        self.bot.call = slow_poll
        with self.assertRaises(Disconnected):
            self.poll()
        self.ratchet.read.assert_not_called()

    def test_session_expires_during_inbox_read_before_delivery(self):
        self.near_expiry()
        self.ratchet.read.side_effect = self.slow_read
        with self.assertRaises(Disconnected):
            self.poll()
        self.assertEqual(len(self.bot.sent), 1)

    def test_session_expires_during_vote_check(self):
        self.near_expiry()
        self.poll()
        token = self.bot.sent[-1]["reply_markup"]["inline_keyboard"][-1][0]["callback_data"]
        self.ratchet.read.side_effect = self.slow_read
        with self.assertRaises(Disconnected):
            self.poll(callback(token, date=self.clock))
        self.ratchet.vote.assert_not_called()
        self.assertFalse(self.bot.answers)

    def test_session_expires_during_vote_before_telegram_ack(self):
        self.near_expiry()
        self.poll()
        token = self.bot.sent[-1]["reply_markup"]["inline_keyboard"][-1][0]["callback_data"]

        def slow_vote(identifier, value):
            self.clock += 1

        self.ratchet.vote.side_effect = slow_vote
        with self.assertRaises(Disconnected):
            self.poll(callback(token, date=self.clock))
        self.ratchet.vote.assert_called_once_with(self.cards[1]["id"], 1)
        self.assertFalse(self.bot.answers)

    def test_revoked_owner_blocks_delivery(self):
        self.poll(self.link)
        self.cards.append(card(2))
        self.ratchet.read.side_effect = Disconnected()
        with self.assertRaises(Disconnected):
            self.poll()
        self.assertEqual(len(self.bot.sent), 1)

    def test_lost_vote_ack_reconciles_against_real_card(self):
        token = self.deliver()[0]["callback_data"]

        def committed(message, value):
            self.assertEqual(self.cards[1]["id"], message)
            self.cards[1]["vote"] = value
            raise Unavailable()

        self.ratchet.vote.side_effect = committed
        self.poll(callback(token))
        self.assertIn("saved", self.bot.answers[-1]["text"].lower())
        self.poll(callback(token, 3))
        self.ratchet.vote.assert_called_once_with(self.cards[1]["id"], 1)

    def test_lost_send_ack_needs_explicit_retry(self):
        self.poll(self.link)
        self.cards.append(card(2))
        self.bot.failure = Unavailable()
        self.poll()
        self.bot.failure = None
        self.poll()
        self.assertEqual(len(self.bot.sent), 2)
        self.poll(command("/retry", 3))
        self.assertEqual(len(self.bot.sent), 3)
        self.poll(command("/retry", 4))
        self.assertEqual(len(self.bot.sent), 3)

    def test_rate_limit_is_retryable(self):
        self.poll(self.link)
        self.cards.append(card(2))
        self.bot.failure = Backoff(10)
        with self.assertRaises(Backoff):
            self.poll()
        self.bot.failure = None
        self.clock += 10
        self.poll()
        self.assertEqual(len(self.bot.sent), 3)
        self.assertEqual(self.bot.sent[1]["text"], self.bot.sent[2]["text"])

    def test_stop_before_pairing_never_writes_to_telegram(self):
        self.poll(command("/stop", 1))
        self.poll(self.link)
        self.assertTrue(self.session.stopped)
        self.assertFalse(self.bot.sent)
        self.ratchet.read.assert_not_called()

    def test_restart_requires_new_link_and_suppresses_old_results(self):
        prior = self.deliver()[0]["callback_data"]
        self.session = Bridge(self.ratchet, self.bot, BOT, USER, clock=lambda: self.clock, report=Mock())
        self.poll(self.link, callback(prior))
        self.assertFalse(self.session.linked)
        self.poll(command("/link " + self.session.code, 3), callback(prior, 4))
        self.assertTrue(self.session.linked)
        self.assertEqual(len(self.bot.sent), 3)
        self.assertNotIn("reply_markup", self.bot.sent[-1])
        self.ratchet.vote.assert_not_called()

    def test_interrupted_vote_needs_new_button_press(self):
        token = self.deliver()[0]["callback_data"]
        self.ratchet.vote.side_effect = Unavailable()
        self.poll(callback(token))
        self.assertIn("Could not confirm", self.bot.answers[-1]["text"])
        self.poll(callback(token))
        self.assertEqual(self.ratchet.vote.call_count, 1)
        self.ratchet.vote.side_effect = None
        self.poll(callback(token, 3))
        self.assertEqual(self.ratchet.vote.call_count, 2)
        self.assertIn("saved", self.bot.answers[-1]["text"])

    def test_replayed_retry_cannot_release_an_uncertain_delivery(self):
        self.poll(self.link)
        self.clock += 180
        self.cards.append(card(2))
        self.bot.failure = Unavailable()
        self.poll()
        self.bot.failure = None
        self.poll(command("/retry", seq=3, date=NOW))
        self.assertEqual(len(self.bot.sent), 2)
        self.clock += 1
        self.poll(command("/retry", seq=4, date=self.clock))
        self.assertEqual(len(self.bot.sent), 3)

    def test_public_link_only(self):
        self.poll(self.link)
        for i, url in enumerate(["http://example.org/", "https://example.org@bad.org/",
                                 "https://example.org/login", "https://example.org/?secret",
                                 "https://example.org/%0a", "https://127.0.0.1/"], 2):
            self.cards.append(card(i, url=url))
            self.poll()
        self.assertEqual(len(self.bot.sent), 1)


if __name__ == "__main__":
    unittest.main()

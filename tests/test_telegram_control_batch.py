"""Private Telegram controls share a poll with other commands and ratings."""

from itertools import permutations

from test_telegram import callback, card, command
from test_telegram_replies import ReplyFixture, reply


class ControlBatch(ReplyFixture):
    def setUp(self):
        super().setUp()
        alert = self.deliver()
        self.useful = alert["reply_markup"]["inline_keyboard"][-1][0]["callback_data"]

    def notice(self, expected, *updates):
        before = len(self.bot.sent)
        self.poll(*updates)
        self.assertEqual(len(self.bot.sent), before + 1)
        self.assertIn(expected, self.bot.sent[-1]["text"])
        self.assertNotIn("reply_markup", self.bot.sent[-1])

    def test_stop_overrides_controls_and_explicit_interactions(self):
        self.cards.append(card(2))
        self.account.reset_mock()
        self.notice("disconnected", command("/pause", 2), callback(self.useful, 3),
                    command("/stop", 4), command("/resume", 5), reply(seq=6), command("/status", 7))
        self.assertTrue(self.session.stopped)
        self.assertFalse(self.account.mock_calls)
        self.assertFalse(self.bot.answers)

    def test_pause_beats_resume_and_status_in_any_order_before_delivery(self):
        for seq, order in enumerate(permutations(("/pause", "/resume", "/status"))):
            with self.subTest(order=order):
                start = 2 + 6 * seq
                self.cards.append(card(start, title="Pending alert"))
                self.notice("Alerts paused.", *(command(name, start + i) for i, name in enumerate(order)))
                self.assertTrue(self.session.paused)
                self.notice("Alerts active.", command("/status", start + 3),
                            command("/resume", start + 4), command("/status", start + 5))
                self.assertFalse(self.session.paused)
        self.assertNotIn("Pending alert", str(self.bot.sent))

    def test_redelivered_resume_cannot_undo_a_later_pause(self):
        self.notice("Alerts paused.", command("/pause", 2))
        resume = command("/resume", 3)
        self.notice("Alerts active.", resume, resume)
        self.notice("Alerts paused.", command("/pause", 4))
        before = len(self.bot.sent)
        self.poll(resume)
        self.poll(dict(resume, update_id=5))
        self.assertTrue(self.session.paused)
        self.assertEqual(len(self.bot.sent), before)
        self.notice("Alerts active.", command("/resume", 6))
        self.assertFalse(self.session.paused)

    def test_pause_preserves_a_queued_rating_but_consumes_the_superseded_resume(self):
        self.cards.append(card(2))
        resume = command("/resume", 3)
        self.notice("Alerts paused.", callback(self.useful, 2), resume, command("/pause", 4))
        self.account.vote.assert_called_once_with(self.cards[0]["id"], 1)
        self.notice("Replies on.", command("/status", 5), dict(resume, update_id=6), command("/status", 7))
        self.assertTrue(self.session.paused)

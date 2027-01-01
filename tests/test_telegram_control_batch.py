"""Private Telegram controls share a poll with other commands and ratings."""

from itertools import permutations

from runtime.telegram.transport import Backoff, Unavailable
from test_telegram import NOW, callback, card, command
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

    def test_malformed_neighbor_cannot_delay_a_direct_stop(self):
        self.account.reset_mock()
        self.notice("disconnected", None, callback(self.useful, 2), command("/stop", 3), {"update_id": True})
        self.assertTrue(self.session.stopped)
        self.assertFalse(self.account.mock_calls)
        self.assertFalse(self.bot.answers)

    def test_malformed_poll_with_only_quoted_stop_still_fails_closed(self):
        self.account.reset_mock()
        before = len(self.bot.sent)
        with self.assertRaises(Unavailable):
            self.poll(None, command("/stop", 2, quote={"text": "quoted"}), command("/pause", 3))
        self.assertTrue(self.session.linked)
        self.assertFalse(self.session.paused)
        self.assertFalse(self.account.mock_calls)
        self.assertEqual(len(self.bot.sent), before)

    def test_pause_beats_resume_and_status_in_any_order_before_delivery(self):
        for seq, order in enumerate(permutations(("/pause", "/resume", "/status"))):
            with self.subTest(order=order):
                start = 2 + 6 * seq
                self.cards.append(card(start, title="Pending alert"))
                self.notice("Alerts paused.", *(command(name, start + i) for i, name in enumerate(order)))
                self.assertTrue(self.session.paused)
                self.notice("Resuming alerts.", command("/status", start + 3),
                            command("/resume", start + 4), command("/status", start + 5))
                self.assertFalse(self.session.paused)
        self.assertNotIn("Pending alert", str(self.bot.sent))

    def test_redelivered_resume_cannot_undo_a_later_pause(self):
        self.notice("Alerts paused.", command("/pause", 2))
        resume = command("/resume", 3)
        self.notice("Resuming alerts.", resume, resume)
        self.notice("Alerts paused.", command("/pause", 4))
        before = len(self.bot.sent)
        self.poll(resume)
        self.poll(dict(resume, update_id=5))
        self.assertTrue(self.session.paused)
        self.assertEqual(len(self.bot.sent), before)
        self.notice("Resuming alerts.", command("/resume", 6))
        self.assertFalse(self.session.paused)

    def test_pause_preserves_a_queued_rating_but_consumes_the_superseded_resume(self):
        self.cards.append(card(2))
        resume = command("/resume", 3)
        self.notice("Alerts paused.", callback(self.useful, 2), resume, command("/pause", 4))
        self.account.vote.assert_called_once_with(self.cards[0]["id"], 1)
        self.notice("Replies on.", command("/status", 5), dict(resume, update_id=6), command("/status", 7))
        self.assertTrue(self.session.paused)

    def test_future_resume_cannot_become_valid_after_rating_backoff(self):
        original = self.bot.call

        def limited(method, **body):
            if method == "answerCallbackQuery":
                raise Backoff(16)
            return original(method, **body)

        self.bot.call = limited
        pause = command("/pause", 3)
        resume = command("/resume", 4, date=NOW + 16)
        with self.assertRaises(Backoff):
            self.poll(callback(self.useful, 2), pause, resume)
        self.assertTrue(self.session.paused)
        self.clock = self.bot.date = NOW + 16
        self.poll(pause, resume)
        self.assertTrue(self.session.paused)

    def test_retry_ignored_while_paused_cannot_release_a_later_uncertain_title(self):
        self.notice("Alerts paused.", command("/pause", 2))
        retry = command("/retry", 3, date=NOW + 6)
        self.poll(retry)
        self.clock = self.bot.date = NOW + 1
        self.notice("Resuming alerts.", command("/resume", 4, date=self.clock))
        self.clock = self.bot.date = NOW + 2
        self.cards.append(card(2, title="New title", created=self.clock * 1000))
        self.bot.failure = Unavailable()
        self.poll()
        self.assertIn("New title", self.bot.sent[-1]["text"])
        self.bot.failure = None
        before = len(self.bot.sent)
        self.poll(dict(retry, update_id=5))
        self.assertEqual(len(self.bot.sent), before)
        self.poll(command("/retry", 6, date=self.clock))
        self.assertEqual(len(self.bot.sent), before + 1)
        self.assertIn("New title", self.bot.sent[-1]["text"])

    def test_interrupted_button_cannot_repeat_a_write_under_another_update_id(self):
        original = self.bot.call

        def limited(method, **body):
            if method == "answerCallbackQuery":
                raise Backoff(10)
            return original(method, **body)

        self.account.vote.side_effect = Unavailable()
        self.bot.call = limited
        button = callback(self.useful, 2)
        pause = command("/pause", 3)
        with self.assertRaises(Backoff):
            self.poll(button, pause)
        self.bot.call = original
        self.clock = self.bot.date = NOW + 10
        self.poll(pause, dict(button, update_id=4))
        self.assertTrue(self.session.paused)
        self.account.vote.assert_called_once()
        self.account.vote.side_effect = None
        self.poll(callback(self.useful, 5))
        self.assertEqual(self.account.vote.call_count, 2)

    def test_unpaired_resume_cannot_reappear_after_link_in_the_same_second(self):
        self.start(enabled=False)
        old = command("/resume", 1, message_id=501)
        self.poll(old, command("/link " + self.session.code, 2), command("/pause", 3))
        self.assertTrue(self.session.paused)
        self.poll(dict(old, update_id=4))
        self.assertTrue(self.session.paused)

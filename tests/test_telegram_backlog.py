"""Private alert pauses discard the backlog without losing new results after resume."""

from runtime.telegram.transport import Unavailable
from test_telegram import card, command
from test_telegram_replies import ReplyFixture


class AlertBacklog(ReplyFixture):
    def setUp(self):
        super().setUp()
        self.start(enabled=False)
        self.poll(command("/link " + self.session.code))

    def advance(self, seconds):
        self.clock += seconds
        self.bot.date = self.clock

    def alerts(self):
        return [body["text"] for body in self.bot.sent if "reply_markup" in body]

    def drain(self):
        for _ in range(len(self.cards) + 1):
            before = len(self.alerts())
            self.poll()
            self.assertLessEqual(len(self.alerts()) - before, 1)

    def transition(self, text, seq, paused):
        before = len(self.bot.sent)
        self.poll(command(text, seq, date=self.clock))
        self.assertEqual(self.session.paused, paused)
        notices = self.bot.sent[before:]
        self.assertTrue(notices)
        for notice in notices:
            self.assertTrue(notice["protect_content"])
            self.assertNotIn("reply_markup", notice)
            for row in self.cards:
                self.assertNotIn(row["title"], notice["text"])
                self.assertNotIn(row["url"], notice["text"])

    def test_pause_silences_queued_and_incoming_results_without_a_catch_up_burst(self):
        self.cards.append(card(1, title="Queued before pause"))
        self.advance(1)
        self.transition("/pause", 2, True)
        self.cards.append(card(2, title="Arrived while paused", created=self.clock * 1000 + 1))
        self.advance(10)
        self.drain()
        self.assertFalse(self.alerts())
        self.transition("/resume", 3, False)
        self.drain()
        self.assertFalse(self.alerts())

    def test_resume_excludes_snapshot_ids_and_late_old_results_but_accepts_new_ones(self):
        self.transition("/pause", 2, True)
        self.advance(10)
        self.cards.append(card(1, title="Clock ahead", created=(self.clock + 5) * 1000))
        self.transition("/resume", 3, False)
        self.cards.extend([card(2, title="Delayed result", created=self.clock * 1000 - 1),
                           card(3, title="Fresh result", created=self.clock * 1000 + 1)])
        self.advance(10)
        self.drain()
        alerts = self.alerts()
        self.assertEqual(len(alerts), 1)
        self.assertIn("Fresh result", alerts[0])

    def test_retry_before_during_and_after_pause_cannot_revive_uncertain_delivery(self):
        self.cards.append(card(1, title="Unconfirmed alert"))
        self.bot.failure = Unavailable()
        self.drain()
        self.assertEqual(len(self.alerts()), 1)
        self.poll(command("/retry", 2))
        self.drain()
        self.bot.failure = None
        attempts = self.alerts()
        self.assertEqual(len(attempts), 2)
        self.transition("/pause", 3, True)
        self.poll(command("/retry", 4))
        self.assertTrue(self.session.paused)
        self.drain()
        self.assertEqual(self.alerts(), attempts)
        self.transition("/resume", 5, False)
        self.poll(command("/retry", 6))
        self.drain()
        self.assertEqual(self.alerts(), attempts)

    def test_resume_while_active_keeps_pending_alerts(self):
        self.cards.extend([card(1, title="First result"), card(2, title="Second result")])
        self.advance(10)
        self.poll(command("/resume", 2, date=self.clock))
        self.assertFalse(self.session.paused)
        self.drain()
        alerts = self.alerts()
        self.assertEqual(len(alerts), 2)
        for row in self.cards:
            self.assertIn(row["title"], " ".join(alerts))

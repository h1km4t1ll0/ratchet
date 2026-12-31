"""Private Telegram control messages use session state alone."""

import unittest

from runtime.telegram.notice import alert_notice


class TestAlertNotice(unittest.TestCase):
    def test_status_reports_current_options_without_changing_them(self):
        for paused in (False, True):
            for replies in (False, True):
                with self.subTest(paused=paused, replies=replies):
                    text = alert_notice("/status", paused, replies, 5400)
                    self.assertIn("Alerts paused." if paused else "Alerts active.", text)
                    self.assertIn("Replies on." if replies else "Replies off.", text)
                    self.assertIn("/resume" if paused else "/pause", text)
                    self.assertNotIn("/pause" if paused else "/resume", text)
                    self.assertIn("/stop", text)
                    self.assertIn("About 1 h 30 min left", text)

    def test_status_uses_approximate_time_capped_at_one_session(self):
        for seconds, expected in (
            (0.01, "Less than a minute"), (59.99, "Less than a minute"),
            (60, "About 1 min"), (3599.8, "About 1 h left"), (3600, "About 1 h left"),
            (12 * 3600, "About 12 h left"), (1_800_000_000, "About 12 h left"),
        ):
            with self.subTest(seconds=seconds):
                self.assertIn(expected, alert_notice("/status", False, False, seconds))

    def test_no_live_controls_after_expiry(self):
        for command in ("/pause", "/resume", "/status"):
            for seconds in (0, -0.5):
                self.assertEqual(alert_notice(command, True, True, seconds), "This session has ended.")

    def test_pause_keeps_pairing_and_only_enabled_interactions(self):
        for replies in (False, True):
            text = alert_notice("/pause", True, replies, 3600)
            self.assertIn("Alerts paused.", text)
            self.assertIn("still paired", text)
            self.assertIn("Ratings and replies" if replies else "Replies off.", text)
            self.assertIn("Ratings", text)
            self.assertIn("From Hex", text)
            self.assertIn("/resume", text)
            self.assertIn("new results only", text)
            self.assertIn("skip", text)

    def test_resume_reports_the_confirmation_requirement_before_reactivation(self):
        text = alert_notice("/resume", True, False, 120)
        self.assertIn("Resuming alerts", text)
        self.assertIn("Telegram confirms", text)
        self.assertIn("new results only", text)
        self.assertIn("/status", text)
        self.assertNotIn("Alerts active.", text)

    def test_repeat_resume_preserves_active_queue(self):
        text = alert_notice("/resume", False, False, 3600)
        self.assertIn("Alerts active.", text)
        self.assertIn("Pending alerts", text)
        self.assertIn("/pause", text)
        self.assertNotIn("resumed", text.lower())
        self.assertEqual(text, alert_notice("/resume", False, True, 900))

    def test_no_echo_or_exact_times_in_brief_notices(self):
        for other in ("", "private title", "/status owner@example.org", "/pause\n123456789", "/stop"):
            self.assertEqual(alert_notice(other, False, False, 1000), "")
        for command in ("/status", "/pause", "/resume"):
            for paused in (False, True):
                for replies in (False, True):
                    text = alert_notice(command, paused, replies, 38121.45)
                    self.assertLessEqual(len(text), 240)
                    self.assertEqual(text, alert_notice(command, paused, replies, 38121.67))
                    self.assertNotRegex(text, r"\d{3}|@|https?://|\d:\d")

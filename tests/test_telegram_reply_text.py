"""Private Inbox content stays local even when a Telegram reply succeeds."""

import unittest

from runtime.telegram.reply_text import clean_input, short_answer


SAVED = "Reply saved. Check From Hex for details."


class ReplyInput(unittest.TestCase):
    def test_plain_text_preserves_the_users_words(self):
        for text in ("Why this one?", "до 2 млн", "How about city/highway mileage?", "好", "🐝" * 500):
            self.assertEqual(clean_input(text), text)
        self.assertEqual(clean_input("  Less like this  "), "Less like this")

    def test_reject_commands_controls_and_long_messages_without_truncating(self):
        for text in (None, {}, 42, "", "   ", "/link code", " /stop", "\u00a0/retry", "/other@bot", "please /stop",
                     "hello\n", "\twhy", "a\x00b", "a\x7fb", "a\u202eb", "a\u200bb", "a\ud800b",
                     "a\u2028b", "a\u2029b", "🐝" * 501, "a" * 500 + " "):
            with self.subTest(text=repr(text)[:20]):
                self.assertIsNone(clean_input(text))


class PrivateSummary(unittest.TestCase):
    def test_local_ratings_report_the_actual_ranking_effect(self):
        for en, ru, status in (
            ("I’ll rank similar matches higher.", "Учту оценку. Похожие варианты получат больший вес.",
             "Rating saved. Similar matches will rank higher."),
            ("I’ll rank similar matches lower.", "Буду реже предлагать похожие варианты.",
             "Rating saved. Similar matches will rank lower."),
            ("Rating saved. You’ve turned off ranking by ratings.",
             "Оценка сохранена. Оценки не влияют на порядок рекомендаций.",
             "Rating saved. Ranking by ratings is off."),
        ):
            for answer in (en, ru):
                self.assertEqual(short_answer(answer, "example.org"), status)
                self.assertEqual(short_answer(answer + " Private details", "example.org"), SAVED)

    def test_local_drom_budget_never_echoes_the_revised_query(self):
        for answer in ("I’ll use “private city до 2000000 2021” for your next Drom search.",
                       "Обновил запрос на Дроме. Следующая подборка учтёт «private city до 9999»."):
            self.assertEqual(short_answer(answer, "auto.drom.ru"), "Budget updated for the next Drom search.")
            self.assertEqual(short_answer(answer, "example.org"), SAVED)
            self.assertEqual(short_answer(answer + " and more", "auto.drom.ru"), SAVED)
        self.assertEqual(short_answer("I’ll use “something else” for your next Drom search.", "auto.drom.ru"), SAVED)

    def test_why_only_names_the_matching_delivery_site(self):
        for answer in ("You said “private history · chat”. I searched for “private query” and found a match on example.org.",
                       "В твоих сообщениях было «private history». Я искал «private query» и нашёл совпадение на example.org."):
            self.assertEqual(short_answer(answer, "example.org"),
                             "Your earlier messages led to a search that matched this result on example.org. See From Hex for details.")
            self.assertEqual(short_answer(answer, "other.org"), SAVED)
            self.assertEqual(short_answer(answer + " Extra", "example.org"), SAVED)

    def test_why_rejects_unpublishable_sites(self):
        for site in ("machine.local", "127.0.0.1", "example.org/account", "example.org\nprivate",
                     "user@example.org", "example.org?token=x", "a." * 45 + "org", "", None, {}):
            answer = f"You said “private”. I searched for “query” and found a match on {site}."
            self.assertEqual(short_answer(answer, site), SAVED)

    def test_unrecognized_generated_and_personal_answers_are_never_forwarded(self):
        for answer in (None, [], {}, 1, "", "private" * 500, "Across your chats I’m following private topics.",
                       "Темы из твоих чатов, за которыми я слежу — private.", "I sent an email. Private history.",
                       "I’ll rank similar matches higher.\n/stop", "You said “private” and found a match on example.org."):
            self.assertEqual(short_answer(answer, "example.org"), SAVED)

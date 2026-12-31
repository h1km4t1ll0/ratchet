"""Limit Telegram input and summarize confirmed local Inbox replies."""

import re
import unicodedata


def clean_input(text: object) -> str | None:
    if not isinstance(text, str) or not 1 <= len(text) <= 500:
        return None
    if any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in text):
        return None
    text = text.strip()
    return text if text and not re.search(r"(?:^|\s)/", text) else None


def public_site(site: object) -> bool:
    """Apply the delivery hostname policy before sharing a site again."""
    return (isinstance(site, str) and len(site) <= 80
            and bool(re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}", site))
            and not re.search(r"\.(local|localdomain|internal|lan|home|invalid|localhost|test|example|onion|arpa|corp|intranet)$", site))


# Match src/radar/inbox.rt's local answers. Never forward the answer itself,
# even when it contains an apparent public title, link or quoted reply.
_RATINGS = {
    "I’ll rank similar matches higher.": 1,
    "Учту оценку. Похожие варианты получат больший вес.": 1,
    "I’ll rank similar matches lower.": -1,
    "Буду реже предлагать похожие варианты.": -1,
    "Rating saved. You’ve turned off ranking by ratings.": 0,
    "Оценка сохранена. Оценки не влияют на порядок рекомендаций.": 0,
}
_RATING_STATUS = {
    1: "Rating saved. Similar matches will rank higher.",
    -1: "Rating saved. Similar matches will rank lower.",
    0: "Rating saved. Ranking by ratings is off.",
}
_SAVED = "Reply saved. Check From Hex for details."


def rating_matches(answer: str, before: int, after: int) -> bool:
    """Only rating replies may change a vote. With ranking off either sign is possible."""
    if answer not in _RATINGS:
        return before == after
    return before == 0 and after in (-1, 1) and _RATINGS[answer] in (0, after)


def _budget_changed(answer: str) -> bool:
    # budget::revise always writes a numeric ceiling in a <=100-character query.
    for prefix, suffix in (("I’ll use “", "” for your next Drom search."),
                           ("Обновил запрос на Дроме. Следующая подборка учтёт «", "».")):
        if answer.startswith(prefix) and answer.endswith(suffix):
            query = answer[len(prefix):-len(suffix)]
            return len(query) <= 100 and bool(re.search(r"(?:^| )до (?:9999|[1-9][0-9]{4,7})(?: |$)", query))
    return False


def short_answer(answer: object, site: object) -> str:
    """Only site, taken from the matched delivery, may enter a status message."""
    if not isinstance(answer, str) or not 1 <= len(answer) <= 2000:
        return _SAVED
    if answer in _RATINGS:
        return _RATING_STATUS[_RATINGS[answer]]
    if site == "auto.drom.ru" and _budget_changed(answer):
        return "Budget updated for the next Drom search."
    if public_site(site):
        for prefix, middle, suffix in (
            ("You said “", "”. I searched for “", f"” and found a match on {site}."),
            ("В твоих сообщениях было «", "». Я искал «", f"» и нашёл совпадение на {site}."),
        ):
            if answer.startswith(prefix) and answer.endswith(suffix):
                evidence, _, query = answer[len(prefix):-len(suffix)].partition(middle)
                if evidence and query:
                    return f"Your earlier messages led to a search that matched this result on {site}. See From Hex for details."
    return _SAVED

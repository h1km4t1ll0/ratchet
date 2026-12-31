"""Private associations on a new watch, fixed before running either selector.

Each owner likes one diagonal of a two-by-two table and dislikes the other.
Every individual row and column has equal support from both sides. Directional
labels assume the joint preference persists in the new context. Controls ask
for source order when the context is missing, conflicting or unrelated.
Opposite signs and source orders are dependent replays of the same stories.
"""

# Earlier watches, new watch, qualifiers, heads, intervening words on each
# watch, then a new head for which neither qualifier has an established lead.
SPACED = (
    (("salzburg", "leipzig", "bremen"), ("morning", "evening"),
     ("concerts", "rehearsals"), ("orchestra", "choir", "piano"), "receptions"),
    (("seattle", "vancouver", "portland"), ("indoor", "outdoor"),
     ("lessons", "tournaments"), ("tennis", "volleyball", "archery"), "screenings"),
    (("ладога", "онега", "байкал"), ("летние", "зимние"),
     ("экспедиции", "соревнования"), ("семейные", "групповые", "школьные"), "фестивали"),
    (("тигры", "рыси", "леопарды"), ("дневные", "ночные"),
     ("наблюдения", "съёмки"), ("полевые", "научные", "любительские"), "повадки"),
)

# Reword one side of the interaction, preserving the intended distinction.
REWORDED = (
    (("postgresql", "sqlite", "mariadb"), ("security", "performance"),
     ("guide", "study"), ("tutorial", "research")),
    (("sailing", "kayaking", "climbing"), ("beginner", "advanced"),
     ("lessons", "gear"), ("classes", "equipment")),
    (("скрипка", "гитара", "виолончель"), ("открытые", "закрытые"),
     ("занятия", "концерты"), ("уроки", "выступления")),
    (("cinematography", "animation", "photography"), ("studio", "field"),
     ("guide", "interview"), ("handbook", "conversation")),
)

# The qualifier now belongs to the watch itself. Each format has opposite
# feedback on two pairs of watches. A third activity has no ratings.
QUALIFIED = (
    (("coastal", "mountain"), ("hiking", "cycling", "camping"), ("equipment lists", "route maps")),
    (("portrait", "landscape"), ("drawing", "painting", "sketching"), ("time lapse", "step by step")),
    (("зимние", "летние"), ("походы", "пробежки", "путешествия"), ("маршруты", "снаряжение")),
    (("vintage", "modern"), ("guitars", "basses", "keyboards"), ("repair costs", "sound samples")),
)

# A word shared by otherwise unrelated compounds should not carry a vote.
FRAGMENTS = (
    (("backups", "archives", "weather"), ("cloud storage", "local storage"), ("cloud cover", "local forecast")),
    (("commuting", "travel", "education"), ("public transport", "private transport"),
     ("public speaking", "private tuition")),
    (("painting", "recording", "football"), ("field notes", "studio notes"), ("field goals", "studio commentary")),
    (("логистика", "торговля", "детский фестиваль"), ("морские перевозки", "воздушные перевозки"),
     ("морские свинки", "воздушные змеи")),
)


def matrix(vote, sign, article, conflict=False):
    """Two rating sessions. Alternate the order and keep all observations the same age in days."""
    history = []
    cells = ((0, 0), (1, 0), (1, 1), (0, 1))
    for session in (0, 1):
        for row, col in (cells if session == 0 else cells[::-1]):
            topic, phrase = article(session, row, col)
            direction = sign if row == col else -sign
            if conflict and session == 1:
                direction = -direction
            history.append(vote(topic, phrase, direction, (1 + len(history)) * 3600))
    return history


def cases(request, vote):
    rows = []

    def contest(group, watch, options, history, preferred=None):
        assert group.startswith("control ") == (preferred is None)
        assert len({v["title"] for v in history}) == len(history)
        assert all(v["query"] != watch for v in history)
        for order in (options, options[::-1]):
            query = request(watch, order, history)
            target = order[0] if preferred is None else options[preferred]
            rows.append((group, f"{watch} {target}", query))

    for sign in (1, -1):
        for topics, qualifiers, heads, middle, neutral in SPACED:
            def spaced(session, row, col):
                return topics[session], f"{qualifiers[row]} {middle[session]} {heads[col]}"

            history = matrix(vote, sign, spaced)
            for col, head in enumerate(heads):
                options = tuple(f"{q} {middle[2]} {head}" for q in qualifiers)
                contest("separated cues", topics[2], options, history, col if sign > 0 else 1 - col)
            partial = tuple(f"{q} {neutral}" for q in qualifiers)
            contest("control missing cue", topics[2], partial, history)
            split = matrix(vote, sign, spaced, conflict=True)
            disputed = tuple(f"{q} {middle[2]} {heads[0]}" for q in qualifiers)
            contest("control split votes", topics[2], disputed, split)

        for topics, qualifiers, heads, new_heads in REWORDED:
            def original(session, row, col):
                return topics[session], f"{qualifiers[row]} {heads[col]}"

            history = matrix(vote, sign, original)
            for col, head in enumerate(new_heads):
                options = tuple(f"{q} {head}" for q in qualifiers)
                contest("reworded pairs", topics[2], options, history, col if sign > 0 else 1 - col)

        for qualifiers, activities, formats in QUALIFIED:
            def qualified(session, row, col):
                return f"{qualifiers[row]} {activities[session]}", formats[col]

            history = matrix(vote, sign, qualified)
            for row, qualifier in enumerate(qualifiers):
                watch = f"{qualifier} {activities[2]}"
                contest("qualified watches", watch, formats, history, row if sign > 0 else 1 - row)

        for topics, rated, options in FRAGMENTS:
            history = [vote(topics[i], rated[j], sign if j == 0 else -sign, hour * 3600)
                       for hour, (i, j) in enumerate(((0, 0), (0, 1), (1, 1), (1, 0)), 1)]
            contest("control fragments", topics[2], options, history)
    return rows

"""Synthetic sparse histories, written before scoring either selector.

These are dependent counterfactuals. A directional label assumes the owner
still prefers the rated kind of story on another watch, including in the
one-vote cases. The controls instead ask for stable source order. Neither
label is a claim about what a particular person would choose.
"""

HOUR = 3600

# One of each sign on a single other watch. Both continuations change form.
# Columns are old watch, new watch, two rated phrases and two new phrases.
SPARSE = (
    ("printmaking", "bookbinding", "linocuts", "stencils", "linocut", "stencil"),
    ("wordplay", "puzzles", "anagram", "palindrome", "anagrams", "palindromes"),
    ("glasswork", "metalwork", "brooches", "pendants", "brooch", "pendant"),
    ("marshes", "lagoons", "heron", "egret", "herons", "egrets"),
    ("интерьеры", "фасады", "барельефы", "витражи", "барельеф", "витраж"),
    ("выпечка", "десерты", "рецепт с финиками", "рецепт с орехами", "финики", "орехи"),
)

# A single like or dislike of the first kind. The alternative is unrated.
# Replaying the same stale snapshot with ranking off must remove that cue.
SINGLE = (
    ("rowing", "surfing", "wetsuits", "wetsuit", "tides"),
    ("cartography", "typography", "watermark", "watermarks", "margins"),
    ("текстиль", "одежда", "узоры", "узор", "цвета"),
    ("сады", "парки", "фонтан", "фонтаны", "аллеи"),
)

# Two other watches agree. Include spelling changes and grammatical forms
# beyond a plain plural. Synonyms with no direct word overlap are harder.
CORROBORATED = {
    "new forms": (
        ("painting", "drawing", "illustration", "still life", "self portrait", "still-life", "self-portrait"),
        ("baking", "grilling", "camping", "knives", "shelves", "knife", "shelf"),
        ("forests", "grasslands", "hills", "butterflies", "foxes", "butterfly", "fox"),
        ("океаны", "озёра", "реки", "подводные съёмки", "береговые съёмки", "подводная съёмка", "береговая съёмка"),
        ("скульптура", "архитектура", "мозаика", "об эскизах", "о макетах", "эскиз", "макет"),
    ),
    "new synonyms": (
        ("nanotechnology", "robotics", "optics", "symposium", "showroom", "colloquium", "exhibition hall"),
        ("tramways", "railways", "ferries", "timetable", "fares", "schedule", "ticket prices"),
        ("комедия", "драма", "мюзикл", "фрагмент", "анонс", "отрывок", "предварительное объявление"),
    ),
}

# A bare watch does not distinguish the two readings.
AMBIGUOUS = (
    ("mercury", "orbital period", "toxic metal"),
    ("ruby", "gemstone cuts", "package manager"),
    ("swift", "nesting season", "compiler diagnostics"),
    ("go", "board tactics", "software packages"),
    ("crane", "wetland birds", "lifting equipment"),
    ("лук", "хранение урожая", "турнир по стрельбе"),
    ("мышь", "сенсор для игр", "зимовка грызунов"),
    ("ключ", "питьевая вода", "дверной замок"),
)

# Similar spelling with no implied preference for either new item.
NEAR_MISSES = (
    ("harbours", "shipyards", "crafts", "boats", "docks", "boots", "dolls"),
    ("bistro", "bakery", "travel", "pastry", "bread", "pasture", "break"),
    ("геология", "добыча", "история", "гранит", "мрамор", "граница", "династия"),
    ("огороды", "грядки", "театр", "репа", "капуста", "репетиция", "капельдинер"),
)


def cases(request, vote):
    rows = []

    def contest(group, watch, a, b, history, target=None, **settings):
        assert group.startswith("control ") == (target is None)
        assert [v["age"] for v in history] == sorted(v["age"] for v in history)
        for order in ((a, b), (b, a)):
            query = request(watch, order, history, **settings)
            expected = order[0] if target is None else target
            rows.append((group, f"{watch} {expected}", query))

    for watch, a, b in AMBIGUOUS:
        contest("control ambiguous", watch, a, b, [])

    for sign in (1, -1):
        for topic, watch, left, right, a, b in SPARSE:
            history = [vote(topic, left, sign, 2 * HOUR), vote(topic, right, -sign, 7 * HOUR)]
            contest("sparse pairs", watch, a, b, history, a if sign > 0 else b)

        for topic, watch, left, a, b in SINGLE:
            history = [vote(topic, left, sign, 5 * HOUR)]
            group = "single like" if sign > 0 else "single dislike"
            contest(group, watch, a, b, history, a if sign > 0 else b)
            contest("control off", watch, a, b, history, rankRatings=False,
                    ratedTitles=[history[0]["title"]])

        for group, items in (*CORROBORATED.items(), ("control near", NEAR_MISSES)):
            for first, second, watch, left, right, a, b in items:
                # Reverse which kind was rated first across watches.
                history = [vote(first, left, sign, HOUR), vote(first, right, -sign, 3 * HOUR),
                           vote(second, right, -sign, 25 * HOUR), vote(second, left, sign, 27 * HOUR)]
                target = None if group == "control near" else (a if sign > 0 else b)
                contest(group, watch, a, b, history, target)
    return rows

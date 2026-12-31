"""Observable changes in private taste, with independent age and order controls.

The owner rates both sides on each earlier watch. The two latest watches
agree on the target except in the balanced control. No candidate has been
rated, and the target never requires guessing an unannounced change.
Histories, signs, source orders and elapsed-time variants reuse stories.
"""

DAY = 86400

# New watch, rated phrases, candidate phrases and previous watches in order
# of last activity. Cover literal carry-over, new word forms in two languages,
# rewording and cross-language transfer without inventing training synonyms.
STORIES = (
    ("Montreal", ("murals", "sculptures"), ("murals downtown", "sculptures downtown"),
     "Ottawa Toronto Halifax Calgary Vancouver Edmonton Victoria Kingston Winnipeg Regina Windsor Hamilton"),
    ("cello", ("quartets", "sonatas"), ("quartet", "sonata"),
     "violin flute clarinet oboe bassoon trumpet viola piano harp saxophone guitar horn"),
    ("bookbinding", ("guide", "opinion"), ("tutorial", "editorial"),
     "embossing calligraphy marbling printmaking woodworking leatherwork weaving pottery sewing carving quilting origami"),
    ("meteorology", ("исследование", "интервью"), ("study", "interview"),
     "климатология экология гидрология вулканология геология астрономия биология океанография физика оптика химия ботаника"),
    ("Казань", ("акварели", "офорты"), ("акварель", "офорт"),
     "Самара Суздаль Псков Москва Рыбинск Ростов Тверь Томск Уфа Омск Ярославль Владимир"),
)

# Each signed day denotes one watch with two distinct ratings. Keep the
# preference separate from the date so that today's ratings can have either
# direction. The pause changes only the clock. The distant comparison
# changes only the dates of the superseded votes.
RECENT = ((0, 1), (2, 1))
PREVIOUS = tuple((day, -1) for day in range(25, 53, 3))
SWITCH = RECENT + PREVIOUS
HISTORIES = (
    ("steady", RECENT + ((25, 1), (40, 1), (55, 1))),
    ("recent split", RECENT + ((4, -1),)),
    ("switch", SWITCH),
    ("after pause", tuple((day + 12, side) for day, side in SWITCH)),
    ("distant switch", RECENT + tuple((day + 90, side) for day, side in PREVIOUS)),
    ("switch back", RECENT + PREVIOUS[:8] + ((80, 1), (85, 1))),
    ("balanced", ((0, 1), (0, -1))),
)


def snapshot(vote, topics, phrases, timeline, sign):
    rows = []
    for index, (day, side) in enumerate(timeline):
        # Vary which format was rated first across watches. Events on the
        # same day still have distinct timestamps in newest-first order.
        for slot in (index % 2, 1 - index % 2):
            age = day * DAY + 600 * (len(rows) + 1)
            direction = sign * side * (1 if slot == 0 else -1)
            row = vote(topics[index], phrases[slot], direction, age)
            row["url"] = f"https://{row['site']}/rss/articles/history{len(rows)}"
            rows.append(row)
    assert len({row["title"] for row in rows}) == len(rows) <= 30
    assert all(a["age"] < b["age"] for a, b in zip(rows, rows[1:]))
    return rows


def cases(request, vote):
    rows = []
    for group, timeline in HISTORIES:
        for watch, rated, options, topics in STORIES:
            for sign in (1, -1):
                history = snapshot(vote, topics.split(), rated, timeline, sign)
                for order in (options, options[::-1]):
                    target = order[0] if group == "balanced" else options[0 if sign == 1 else 1]
                    query = request(watch, order, history)
                    rows.append((group, f"{watch} {target}", query))
    return rows

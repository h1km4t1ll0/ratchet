"""Additional synthetic replays against a previous full Radar selector.

The cold labels are judgments of topical support, not owner feedback. Neutral
rows ask for stable source order when the query does not resolve a sense or
the only evidence is a misleading word fragment. These are diagnostic goals,
not hard eligibility rules. All article titles include the exact watch.
"""


# Watch, supporting continuation, distractor. Neither side has been rated.
COLD = {
    "qualified": (
        ("java coffee", "roasted beans", "compiler flags"),
        ("python snakes", "reptile habitats", "runtime libraries"),
        ("rust corrosion", "oxidation on steel", "compiler performance"),
        ("apple orchard", "pruning trees", "software update"),
        ("bass guitar", "fretboard tuning", "fishing tackle"),
        ("питон змея", "сезон линьки", "пакеты для разработки"),
    ),
    "mixed cold": (
        ("портретная фотография", "portrait lenses", "football tactics"),
        ("astronomy", "орбиты планет", "городские маршруты"),
        ("linux kernel", "обновление драйверов", "посадка деревьев"),
        ("садоводство", "seedling care", "electric motors"),
        ("beekeeping", "пчелиные ульи", "морские течения"),
        ("джаз", "saxophone improvisation", "bicycle repairs"),
    ),
    "cold forms": (
        ("orchid care", "repotting orchids", "city events"),
        ("fossil hunting", "fossils from the coast", "new merchandise"),
        ("парусный спорт", "на парусных яхтах", "вечер встреч"),
        ("перелётные птицы", "маршруты перелётных птиц", "новости недели"),
    ),
    "ambiguous": (
        ("python", "snake habitats", "programming languages"),
        ("rust", "surface oxidation", "memory safety"),
        ("java", "coffee roasting", "virtual machines"),
        ("питон", "длина змеи", "пакеты для разработки"),
        ("bass", "fishing tackle", "guitar strings"),
    ),
}

# Two other watches carry the same preference. Held-out phrases are new.
# The false friends should not inherit either sign. Drift deliberately asks
# for a new preference without communicating that change to the selector.
TRANSFER = {
    "inflection": (
        ("embroidery", "mosaics", "weaving", "sketches", "monologues", "sketch", "monologue"),
        ("harps", "flutes", "violins", "recital", "rehearsal", "recitals", "rehearsals"),
        ("volcanoes", "canyons", "rivers", "documentaries", "diaries", "documentary", "diary"),
        ("поэзия", "балет", "театр", "репортаж", "афиша", "репортажи", "афиши"),
        ("города", "деревни", "острова", "прогулки", "маршруты", "прогулками", "маршрутам"),
        ("керамика", "роспись", "резьба", "выставка", "ярмарка", "выставки", "ярмарки"),
    ),
    "mixed votes": (
        ("astronomy", "oceanography", "geology", "интервью", "исследования", "interviews", "studies"),
        ("переводы", "литература", "поэзия", "podcasts", "reviews", "подкаст", "рецензия"),
        ("украшения", "декор", "мебель", "мастерская", "каталог", "workshop", "catalogue"),
        ("hiking", "kayaking", "cycling", "routes", "equipment", "маршруты", "снаряжение"),
    ),
    "false friends": (
        ("opera", "ballet", "woodcraft", "artist", "concert", "artisan", "concrete"),
        ("theatre", "books", "wildlife", "novel", "edition", "novelty", "expedition"),
        ("музыка", "театр", "сад", "орган", "хор", "органика", "хоровод"),
        ("поездки", "походы", "ремесло", "карта", "маршрут", "картон", "ткани"),
        ("gardens", "cities", "fabrics", "polish", "statue", "police", "status"),
    ),
    "unseen senses": (
        ("crafts", "dancing", "painting", "seminar", "newsletter", "class", "bulletin"),
        ("architecture", "fashion", "ceramics", "exhibit", "contest", "showcase", "competition"),
    ),
    "drift": (
        ("deserts", "valleys", "islands", "postcards", "memoirs", "memoir", "postcard"),
        ("теннис", "хоккей", "футбол", "интервью", "прогноз", "прогнозы", "интервью игроков"),
    ),
}

# A×B and C×D are preferred to A×D and C×B (and vice versa). Every
# individual word occurs equally often with either sign, so a unigram
# vote is insufficient. New articles share a phrase with older votes.
PHRASES = (
    ("wetlands", "woodlands", "tundra", "field", "studio", "recordings", "notes"),
    ("ceramics", "jewellery", "sculpture", "glass", "wood", "carving", "polishing"),
    ("книги", "фильмы", "спектакли", "краткие", "длинные", "отзывы", "пересказы"),
)


def cases(request, vote):
    rows = []

    def contest(group, watch, options, history, target=None, **settings):
        for order in (options, options[::-1]):
            query = request(watch, order, history, **settings)
            expected = order[0] if target is None else target
            rows.append((group, f"{watch} {expected}", query))

    for group, items in COLD.items():
        for watch, a, b in items:
            contest(group, watch, (a, b), [], None if group == "ambiguous" else a)

    for sign in (1, -1):
        for group, items in TRANSFER.items():
            for first, second, watch, left, right, a, b in items:
                history = [vote(topic, phrase, label) for topic in (first, second)
                           for phrase, label in ((left, sign), (right, -sign))]
                target = a if sign == 1 else b
                contest(group, watch, (a, b), history, None if group == "false friends" else target)

        for first, second, watch, a, c, b, d in PHRASES:
            history = [vote(topic, f"{x} {y}", label) for topic in (first, second)
                       for x, y, label in ((a, b, sign), (c, d, sign), (a, d, -sign), (c, b, -sign))]
            for tail in (b, d):
                options = (f"{a} {tail}", f"{c} {tail}")
                target = options[0] if (tail == b) == (sign == 1) else options[1]
                contest("paired words", watch, options, history, target)

        # A stale snapshot after opt-out cannot decide a contest. A hide
        # must remove the exact term, leaving its plural visible.
        history = [vote(topic, "mural", sign) for topic in ("stonework", "woodwork")]
        contest("opt-out", "brickwork", ("mural", "murals"), history,
                rankRatings=False, ratedTitles=[v["title"] for v in history])
        contest("hide", "brickwork", ("mural", "murals"), history, "murals",
                preference=dict(mode="hide", term="mural"))
    return rows


def run(reference, candidate, request, vote, evaluate):
    rows = cases(request, vote)
    queries = [query for _, _, query in rows]
    old = evaluate(reference, queries)
    new = evaluate(candidate, queries)
    assert len(old) == len(new) == len(rows)
    outcomes = {}
    for (group, target, query), (_, before), (_, after) in zip(rows, old, new):
        visible = [item["title"] for item in query["web"]] if group != "hide" else [target]
        for result in (before, after):
            actual = [result["title"]] + [item["title"] for item in result["alternatives"]]
            assert sorted(actual) == sorted(visible), (group, visible, actual)
        if group == "opt-out":
            assert not any(after["ranking"][key] for key in ("votes", "pairs", "pairwise", "context", "explore"))
            assert after["title"] == target
        outcomes.setdefault(group, []).append((before["title"] == target, after["title"] == target))

    print("Additional synthetic replays, full selectors, dependent orders and vote reversals")
    print("Ambiguous, false friends and opt-out measure source-order retention.")
    print("Ties mean unchanged outcomes, including shared misses.")
    print("cohort             n   old hits  new hits   wins   losses   ties")
    summary = {}
    for group, values in outcomes.items():
        old_hits, new_hits = map(sum, zip(*values))
        wins = values.count((False, True))
        losses = values.count((True, False))
        ties = len(values) - wins - losses
        print(f"{group:16s}{len(values):4d}{old_hits:11d}{new_hits:10d}{wins:7d}{losses:9d}{ties:7d}")
        summary[group] = wins, losses, ties
    return summary

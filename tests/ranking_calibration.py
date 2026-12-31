"""Calibrate a one-point tiebreak independently of lexical and topic scores."""
import json


DAY = 86400
SOURCE = "boatyard"
TOPIC = "breakwater"
PREFERRED = "gondolas"
OTHER = "pinnaces"
ORDER = [OTHER, PREFERRED]
TIE = dict(semantic=0, pairwise=1, context=0, explore=0, pairs=1, votes=2)


def directions(request, vote):
    # Both inflections are new to the lexical scorer. Cross the input
    # order, chronology and preference independently. The older vote
    # need not be the negative one, even at the last eligible second.
    for source, topic, a, b, x, y in (
            (SOURCE, TOPIC, "gondola", "pinnace", PREFERRED, OTHER),
            ("orchard", "hedgerow", "cranberry", "mulberry", "cranberries", "mulberries")):
        for sign in (-1, 1):
            for age_a, age_b in ((15 * DAY - 1, 0), (600, 601)):
                votes = [vote(source, a, sign, age_a), vote(source, b, -sign, age_b)]
                for history in (votes, votes[::-1]):
                    for order in ([x, y], [y, x]):
                        case = request(topic, order, history, rankRatings=True)
                        case["compare"] = True
                        yield case, f"{topic} {x if sign > 0 else y}", (source, a, b)


def controls(request, vote):
    # Put the disfavored story or an unrelated one first. A spurious
    # promotion must also be detectable in a sole survivor's receipt.
    up = vote(SOURCE, "gondola", 1, 60)
    down = vote(SOURCE, "pinnace", -1, 600)
    pair = [up, down]
    spare = "portholes"

    def case(order=ORDER, history=pair, **options):
        return request(TOPIC, order, history, **options)

    for label, rows in (
        ("no ratings", []),
        ("only positive vote", [up]),
        ("only negative vote", [down]),
        ("both positive", [up, dict(down, vote=1)]),
        ("both negative", [dict(up, vote=-1), down]),
        ("simultaneous", [up, dict(down, age=up["age"])]),
        ("negative age", [dict(up, age=-1), down]),
        ("unmeasured age", [up, dict(down, age="600")]),
        ("different source query", [up, vote("shipwright", "pinnace", -1, 600)]),
        ("different source site", [up, dict(down, site="news.ycombinator.com")]),
        ("opposed at source", [up, down, dict(up, vote=-1, age=15)]),
        ("opposed elsewhere", [up, down, vote("shipwright", "gondola", -1, 15)]),
        ("existing topic reward", [up, down, vote(TOPIC, "oarlock", 1, 45)]),
        ("existing topic penalty", [up, down, vote(TOPIC, "oarlock", -1, 45)]),
        ("ambiguous training", [vote(SOURCE, "gondola mooring", 1, 60), down]),
        ("negated training", [vote(SOURCE, "without gondola", 1, 60), down]),
        ("sensitive training", [vote(SOURCE, "private gondola", 1, 60), down]),
    ):
        yield label, case(history=rows)
    for index in (0, 1):
        for age in (None, 15 * DAY):
            rows = [dict(v) for v in pair]
            if age is None:
                del rows[index]["age"]
            else:
                rows[index]["age"] = age
            yield f"vote {index} age {age}", case(history=rows)

    for label, order in (
        ("no positive candidate", [OTHER, spare]),
        ("no negative candidate", [spare, PREFERRED]),
        ("one result", [PREFERRED]),
        ("third tie after", [*ORDER, spare]),
        ("third tie before", [spare, *ORDER]),
        ("third tie between", [OTHER, spare, PREFERRED]),
        ("another positive match", [*ORDER, PREFERRED]),
        ("both signals on one story", [OTHER, f"{OTHER} {PREFERRED}"]),
        ("qualified candidate", [OTHER, f"varnished {PREFERRED}"]),
        ("negated candidate", [OTHER, f"without {PREFERRED}"]),
        ("handle candidate", [OTHER, f"@{PREFERRED}"]),
        ("path candidate", [OTHER, f"/{PREFERRED}"]),
    ):
        yield label, case(order)

    for word in ("keel", "edition"):
        yield f"short or generic family {word}", case([OTHER, f"{word}s"],
                                                      [vote(SOURCE, word, 1, 60), down])
    yield "opted out", case(rankRatings=False, ratedTitles=[v["title"] for v in pair])
    yield "unrelated rule", case(preference=dict(mode="boost", term=spare))
    yield "lower rule", case(preference=dict(mode="lower", term=PREFERRED))
    yield "boost rule", case(preference=dict(mode="boost", term=OTHER))
    ignored = dict(site=up["site"], title=f"{TOPIC} {spare}", query=TOPIC,
                   opened=False, responded=False, age=2 * DAY)
    # A common topic penalty leaves a numerical tie. Neither story should
    # recover even one point from the pair while this penalty is active.
    yield "both unanswered", case(passive=True, ignored=[ignored])

    earlier = case()
    earlier["web"][1]["created_at_i"] -= 1
    yield "one second older", earlier
    # The reference route admits undated encyclopedia pages. A zero
    # timestamp on both sides is not evidence of equal freshness.
    for label, sites, age in (
        ("missing dates", ["en.wikipedia.org", "en.wikipedia.org"], None),
        ("stale tie", ["en.wikipedia.org", "en.wikipedia.org"], 7 * DAY),
        ("different sites", ["en.wikipedia.org", "ru.wikipedia.org"], 0),
    ):
        other = case(history=[dict(v, site=sites[0]) for v in pair])
        for i, site in enumerate(sites):
            other["web"][i].update(site=site, url=f"https://{site}/?curid={10+i}",
                                   created_at_i=other["now"] - age if age is not None else 0)
        yield label, other


def filtered(request, vote):
    # A rejected negative leg cannot justify scoring the surviving one.
    pair = [vote(SOURCE, "gondola", 1, 60), vote(SOURCE, "pinnace", -1, 600)]
    for why in ("excluded", "stale", "future", "hidden", "seen"):
        case = request(TOPIC, ORDER, pair, instant=True, recentTitles=[])
        job, rejected = case["job"], case["web"][0]
        if why == "excluded":
            job["exclude"] = [rejected["url"]]
        elif why == "stale":
            rejected["created_at_i"] -= 7 * DAY
        elif why == "future":
            rejected["created_at_i"] += 1
        elif why == "hidden":
            job["preference"] = dict(mode="hide", term=OTHER)
        else:
            job["recentTitles"] = [rejected["title"]]
        yield why, case


def run(program, request, vote, evaluate):
    inactive = list(controls(request, vote))
    active = list(directions(request, vote))
    # Reuse the driver across an owner change, a deletion and an opt-out.
    cases = [case for _, case in inactive] + [case for case, _, _ in active]
    output = evaluate(program, cases + [cases[0]])
    assert output[0] == output[-1]
    for (label, case), (_, row) in zip(inactive, output):
        expected = [item["url"] for item in case["web"]]
        actual = [row["url"], *(item["url"] for item in row["alternatives"])]
        assert actual == expected, (label, actual, expected, row)
        assert not any(row["ranking"][name] for name in ("pairwise", "context", "explore")), (label, row)

    for (case, expected, private), (baseline, row) in zip(active, output[len(inactive):]):
        assert len(baseline) == 2 and baseline[0] == baseline[1], (case, baseline)
        assert row["title"] == expected and row["ranking"] == TIE, (case, row)
        assert len(row["alternatives"]) == 1, row
        for article in [row, *row["alternatives"]]:
            assert any(all(article[key] == original[key] for key in ("title", "url", "site"))
                       for original in case["web"]), row
        assert row["url"] != row["alternatives"][0]["url"], row
        reason = row["reason"].lower()
        assert any(token in reason for token in ("rated", "rating", "feedback", "preference")), row
        assert not any(word in reason for word in private), row
        encoded = json.dumps(row).lower()
        assert not any(token in encoded for token in (private[0], "local:", "learned:")), row
    rejected = list(filtered(request, vote))
    results = evaluate(program, [case for _, case in rejected])
    for (why, case), (_, row) in zip(rejected, results):
        assert row["url"] == case["web"][1]["url"] and not row["alternatives"], (why, row)
        assert not any(row["ranking"].values()), (why, row)
    n = len(inactive) + len(rejected)
    print(f"PASS  pairwise tiebreak on {len(active)} directions and {n} abstention controls")

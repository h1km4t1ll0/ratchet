"""Public selection invariants when dated preferences disagree across chats."""
import json


DAY = 86400


def run(program, request, vote, evaluate):
    def replay(batch):
        rows = evaluate(program, batch)
        for _, receipt in rows:
            text = json.dumps(receipt, ensure_ascii=False).casefold()
            assert not any(key in text for key in ("hawthorn", "jettyseal", "hiddenorchard")), receipt
            assert "matchedQuery" not in receipt
        return [receipt for _, receipt in rows]

    admission(request, vote, replay)
    delivery(request, vote, replay)
    independent(request, vote, replay)
    listings(request, vote, replay)
    print("PASS  original veto margins, delivery boundaries, independent cues and private opt-out")


def admission(request, vote, replay):
    # The selector always has a neutral fallback. Check membership, including
    # alternatives, because the adaptive pass may reorder *admitted* items.
    # Each tuple fixes the original rounded deficit on either side of a gate.
    # Positive 14-day vote = 8. Four 28-day negatives plus a final 43- or
    # 42-day negative weigh 23 or 24, giving deficits of 17 and 18.
    # Fresh news has 69 support. A deficit of 45 plus the 24-point floor
    # ties it, which must fail even on a manual watch with an explicit boost.
    margins = [
        (17, [14], [28] * 4 + [43]),
        (18, [14], [28] * 4 + [42]),
        (44, [14], [28] * 17 + [61]),
        (45, [14], [28] * 17 + [60]),
        # Change the direction of the correction. Retiring old support
        # while ranking cannot retroactively narrow admission either.
        (17, [28, 28, 60], [0, 0]),
        (18, [28, 28, 61], [0, 0]),
        (44, [42, 60], [0] * 5),
        (45, [42, 61], [0] * 5),
    ]
    batch = []
    expected = []
    for deficit, likes, dislikes in margins:
        votes = [(day, 1) for day in likes] + [(day, -1) for day in dislikes]
        history = [vote(f"hawthorn{i}", f"inlay jettyseal{i}", sign, age * DAY)
                   for i, (age, sign) in enumerate(sorted(votes))]
        for learned in (False, True):
            for mode in ("", "boost", "hide"):
                rule = dict(preference=dict(mode=mode, term="inlay")) if mode else {}
                batch.append(request("textiles", ["ribbons", "inlay"], history, learned=learned, **rule))
                expected.append((deficit, learned, mode))
    for (deficit, learned, mode), result in zip(expected, replay(batch)):
        admitted = deficit < (18 if learned else 45)
        titles = [result["title"]] + [row["title"] for row in result["alternatives"]]
        wanted = ["textiles ribbons"]
        if admitted and mode != "hide":
            wanted.append("textiles inlay")
        assert sorted(titles) == sorted(wanted), (deficit, learned, mode, result)
        assert result.get("hidden", 0) == int(admitted and mode == "hide"), result


def delivery(request, vote, replay):
    # An expired exact rating keeps its duplicate identity. When ranking
    # is off only the dedicated ratedTitles snapshot may block a title.
    history = [vote("hawthorn", "inlay jettyseal", 1),
               vote("hiddenorchard", "inlay jettyseal", -1, 28 * DAY)]
    duplicate = vote("textiles", "INLAY", 1, 220 * DAY)

    def case(seconds=0, **options):
        row = request("textiles", ["ribbons", "inlay"], history, instant=True,
                      recentTitles=[], preference=dict(mode="boost", term="inlay"), **options)
        row["web"][1]["created_at_i"] -= seconds
        return row

    edge, stale, future = case(7 * DAY - 1), case(7 * DAY), case(-1)
    rated, excluded, recent = case(), case(), case()
    rated["job"]["history"] = history + [duplicate]
    excluded["job"]["exclude"] = [excluded["web"][1]["url"]]
    recent["job"]["recentTitles"] = ["TEXTILES: Inlay"]
    disabled = case(rankRatings=False, ratedTitles=["TEXTILES: Inlay"])
    clean = case(rankRatings=False, ratedTitles=[])
    clean["job"]["history"] = []
    stale_snapshot = case(rankRatings=False, ratedTitles=[])
    stale_snapshot["job"]["history"] = history + [duplicate]
    batch = [edge, clean, stale_snapshot, stale, future, rated, excluded, recent, disabled]
    accepted, empty, ignored, *blocked = replay(batch)
    assert empty == ignored
    for result in accepted, empty:
        assert result["title"] == "textiles inlay" and len(result["alternatives"]) == 1, result
        assert "inlay" not in result["reason"].casefold() and not any(result["ranking"].values()), result
    assert accepted["publishedAt"] == edge["web"][1]["created_at_i"] * 1000
    for result in blocked:
        assert result["title"] == "textiles ribbons" and not result["alternatives"], result


def independent(request, vote, replay):
    # A correction to one word of a rated title is not a correction to
    # every other word in that title. Check both directions separately.
    for sign in (-1, 1):
        previous = [vote(f"hawthorn{i}", f"inlay brocade jettyseal{i}", sign, 28 * DAY)
                    for i in range(3)]
        revised = [vote("hiddenorchard", "inlay", -sign)] + previous
        pair = ["ribbons", "brocade"] if sign > 0 else ["brocade", "ribbons"]
        before, after = replay([request("textiles", pair, votes) for votes in (previous, revised)])
        for result in before, after:
            assert result["title"] == "textiles " + pair[1] and result["alternatives"], result

    # Opting out of ratings preserves both cold topic support and the
    # independently enabled silence penalty, even with conflicting history.
    stale = [vote("hawthorn", "aperture jettyseal", -1),
             vote("hiddenorchard", "aperture jettyseal", 1, 28 * DAY)]
    # The original deficit of 14 admits this article. Its contrary fresh
    # vote must suppress even a valid cold concept bonus while ratings are on.
    negative, = replay([request("photography", ["aperture"], stale, learned=True)])
    rank = negative["ranking"]
    assert rank["semantic"] == rank["explore"] == 0 and max(rank["pairwise"], rank["context"]) <= 0, negative

    seen = [dict(site=stale[0]["site"], query="hawthorn", title=f"hawthorn aperture jettyseal{i}",
                 opened=False, responded=False, age=DAY) for i in range(3)]
    batch = [request("photography", ["festival", "aperture"], votes, rankRatings=False,
                     ratedTitles=[], passive=passive, ignored=seen)
             for passive in (False, True) for votes in ([], stale)]
    cold, off, passive, both = replay(batch)
    assert cold == off and passive == both
    assert cold["ranking"]["semantic"] > 0 and cold["title"] == "photography aperture"
    assert passive["title"] == "photography festival" and passive["alternatives"][0]["title"] == cold["title"]
    for result in cold, passive:
        assert not any(result["ranking"][name] for name in ("pairwise", "context", "explore", "pairs", "votes"))


def listings(request, vote, replay):
    # Vehicle ordering still uses the original lexical history. Its reason
    # must describe that score even if news ranking retired the same cue.
    for sign in (-1, 1):
        history = [vote("transport", "hybrid review", -sign)] + [
            vote("transport", f"hybrid event{i}", sign, 28 * DAY) for i in range(8)]
        for options in (["classic", "hybrid"], ["hybrid", "classic"], ["hybrid"]):
            case = request("toyota", [f"camry {name}, 2021 · 123000 ₽" for name in options], history)
            case["route"] = "cars"
            for index, row in enumerate(case["web"]):
                row.update(site="auto.drom.ru",
                           url=f"https://auto.drom.ru/city/toyota/camry/1234{index}.html",
                           excerpt="synthetic listing", price=123000, priceMin=1, priceMax=999999,
                           year=2021, yearMin=2018, yearMax=2025)
            result, = replay([case])
            assert not any(result["ranking"].values()), result
            expected = sign == 1 or len(options) == 1
            assert ("hybrid" in result["title"]) == expected, result
            if expected:
                assert ("favor" if sign == 1 else "lowered") in result["reason"], result

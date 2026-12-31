"""Cross-watch spelling transfer, abstention and literal title boundaries."""
import json


WATCHES = ("violetglen", "lindenridge", "juniperstrand", "birchmeadow")
ACCENTED = ("façade", "mosaïque")
PLAIN = ("facade", "mosaique")
DAY = 86400


def feedback(vote, pair, direction=1, sources=WATCHES[:2]):
    return [vote(source, word, sign) for source in sources
            for word, sign in zip(pair, (direction, -direction))]


def replay(program, evaluate, batch):
    results = []
    for query, (_, result) in zip(batch, evaluate(program, batch)):
        text = json.dumps(result, ensure_ascii=False).casefold()
        for marker in (*WATCHES, "thistlewharf", "learned:", "local:", "variant:"):
            assert marker not in text, result
        assert "matchedQuery" not in result
        if not result.get("hidden"):
            expected = sorted(row["title"] for row in query["web"])
            visible = [result["title"]] + [row["title"] for row in result["alternatives"]]
            assert sorted(visible) == expected, result
        results.append(result)
    return results


def transfers(program, request, vote, evaluate):
    # Every challenge changes both spellings. Neither the order nor a fixed
    # preference for one variant can consistently identify the useful item.
    contrasts = [
        (ACCENTED, PLAIN),
        (("harbour", "armour"), ("harbor", "armor")),
        (("harbour", "armour"), ("harbors", "armors")),
        (("loaf", "knife"), ("loaves", "knives")),
        (("tapestry", "bookmark"), ("tapestries", "bookmarks")),
    ]
    batch = []
    targets = []
    for left, right in contrasts:
        for training, pair in ((left, right), (right, left)):
            for direction in (1, -1):
                votes = feedback(vote, training, direction)
                for order in (pair, pair[::-1]):
                    batch.append(request("folkcraft", order, votes))
                    targets.append(pair[0 if direction == 1 else 1])
    for result, target in zip(replay(program, evaluate, batch), targets):
        assert result["title"] == "folkcraft " + target, (target, result)
        rank = result["ranking"]
        assert rank["pairwise"] + rank["context"] > 0 and rank["votes"] > 0, result
        assert rank["explore"] == rank["semantic"] == 0, result


def abstention(program, request, vote, evaluate):
    votes = feedback(vote, ACCENTED)
    one = votes[:2]
    repeated = one + [dict(row, title=row["title"] + " thistlewharf") for row in one]
    opposed = votes + feedback(vote, PLAIN, -1, WATCHES[2:])
    # All four supporting headlines have a spelling related to the
    # candidate, but only two distinct watches agree on each side.
    disputed = ("façades", "mosaïques")
    batch = []

    def neutral(pair, history, **options):
        for order in (pair, pair[::-1]):
            batch.append(request("folkcraft", order, history, **options))

    neutral(PLAIN, one)
    neutral(PLAIN, repeated)
    # Formatting differences between two copies of a query must not
    # create a second source, even if the headlines themselves differ.
    for source in (WATCHES[0].upper(), WATCHES[0] + " "):
        revised = feedback(vote, ("façade sketch", "mosaïque sketch"), sources=[source])
        neutral(PLAIN, one + revised)
    neutral(PLAIN, [dict(row, age=15 * DAY) for row in votes])
    neutral(PLAIN, votes, rankRatings=False, ratedTitles=[v["title"] for v in votes])
    neutral(disputed, opposed)
    # Two independent watches agree about the phrase. A contrary vote
    # disputes the bare word. Dropping the qualifier cannot turn that
    # phrase agreement into an unqualified spelling preference.
    qualifiers = feedback(vote, ("façade design", "mosaïque design"))
    correction = feedback(vote, ACCENTED, -1, WATCHES[2:3])
    neutral(PLAIN, votes + correction)
    neutral(PLAIN, qualifiers + correction)
    neutral(("without facade", "without mosaique"), votes)
    neutral(PLAIN, feedback(vote, ("not a façade", "not a mosaïque")))
    neutral(PLAIN, feedback(vote, ("façade/thistlewharf", "mosaïque@thistlewharf")))
    neutral(("fаcade", "mosаique"), votes)  # Cyrillic а in each word
    neutral(("facade17", "mosaique12"), votes)
    neutral(("facadework", "mosaiqueware"), votes)
    neutral(("organization", "oxidation"), feedback(vote, ("organiser", "oxidiser")))
    neutral(("sleeve", "archive"), feedback(vote, ("sleef", "archif")))
    neutral(("sleeves", "archives"), feedback(vote, ("sleef", "archif")))
    neutral(("secret", "password"), feedback(vote, ("sécret", "paśsword")))
    neutral(("minisecret", "minipassword"), feedback(vote, ("minisécret", "minipaśsword")))
    for case, result in zip(batch, replay(program, evaluate, batch)):
        assert result["title"] == case["web"][0]["title"], result
        rank = result["ranking"]
        assert all(rank[k] == 0 for k in ("pairwise", "context", "explore", "semantic")), result
        if not case["job"].get("rankRatings", True):
            assert not any(rank.values()), result


def literal(program, request, vote, evaluate):
    history = feedback(vote, ACCENTED)
    pair = PLAIN[::-1]
    batch = [request("folkcraft", pair, history, preference=dict(mode=mode, term=term))
             for mode, term in (("hide", "façade"), ("hide", "FACADE"),
                                ("boost", "mosaique"), ("lower", "facade"))]
    alias, hidden, boosted, lowered = replay(program, evaluate, batch)
    assert alias["title"] == "folkcraft facade" and not alias.get("hidden"), alias
    assert hidden["hidden"] == 1 and not hidden["alternatives"], hidden
    for result in hidden, boosted, lowered:
        assert result["title"] == "folkcraft mosaique", result
    assert not any(boosted["ranking"].values())
    for result in alias, hidden, boosted, lowered:
        assert all(word not in result["reason"].casefold() for word in (*ACCENTED, *PLAIN)), result

    # Dropping and restoring corroboration in one process must never carry
    # learned indices, text or rewards into an empty or disabled profile.
    repeated, removed, disabled, empty, restored = replay(program, evaluate, [
        request("folkcraft", pair, history), request("folkcraft", pair, history[:2]),
        request("folkcraft", pair, history, rankRatings=False, ratedTitles=[]),
        request("folkcraft", pair, []), request("folkcraft", pair, history)])
    assert repeated == restored and repeated["title"] == "folkcraft facade"
    assert disabled == empty and removed["title"] == empty["title"] == "folkcraft mosaique"


def run(program, request, vote, evaluate):
    transfers(program, request, vote, evaluate)
    abstention(program, request, vote, evaluate)
    literal(program, request, vote, evaluate)
    print("PASS  spelling transfer, corroboration, cancellation, literal controls and private receipts")
    comparison_boundaries(program, request, vote, evaluate)
    combining_accents(program, request, vote, evaluate)
    unilateral_exploration(program, request, vote, evaluate)
    print("PASS  two-way spelling ties, publication dates, silence, combining accents and novelty")


def unchanged(case, result):
    ordered = [result["title"]] + [row["title"] for row in result["alternatives"]]
    assert ordered == [row["title"] for row in case["web"]], result
    assert not any(result["ranking"][k] for k in ("pairwise", "context", "explore", "semantic")), result
    assert "broke a tie" not in result["reason"], result


def comparison_boundaries(program, request, vote, evaluate):
    history = feedback(vote, ACCENTED)
    batch = []
    controls = []
    for order in (PLAIN, PLAIN[::-1]):
        # A standalone spelling hypothesis carries no reward or penalty.
        batch.append(request("folkcraft", (order[0], "beadwork"), history))
        batch.append(request("folkcraft", ("beadwork", order[0]), history))
        for position in range(3):
            triple = list(order)
            triple.insert(position, "beadwork")
            batch.append(request("folkcraft", triple, history))

        undated = [dict(row) for row in history]
        for row in undated:
            del row["age"]
        batch.append(request("folkcraft", order, undated))
        for separator in ("_", ".", "+", "#"):
            case = request("folkcraft", order, history)
            for article in case["web"]:
                article["title"] = article["title"].replace(" ", separator)
            batch.append(case)
            coded = [dict(row, title=row["title"].replace(" ", separator)) for row in history]
            batch.append(request("folkcraft", order, coded))

        # Web pages remain eligible with a missing or week-old date, so
        # both articles are genuinely visible at either side of the cutoff.
        for age in (None, 7 * DAY, 7 * DAY - 1):
            case = request("folkcraft", order, history)
            case["route"] = "web"
            for index, row in enumerate(case["web"]):
                row.update(site="folkcraft.test", url=f"https://folkcraft.test/story/{index}",
                           excerpt="A synthetic account of a regional craft exhibition.",
                           created_at_i=0 if age is None else case["now"] - age)
            (controls if age == 7 * DAY - 1 else batch).append(case)

        # The same exposure penalizes both choices equally. They still tie,
        # so the control isolates the silence veto from ordinary ordering.
        seen = dict(site=history[0]["site"], query=WATCHES[0], age=DAY,
                    title=f"{WATCHES[0]} facade mosaique", opened=False, responded=False)
        batch.append(request("folkcraft", order, history, passive=True, ignored=[seen]))
        controls.append(request("folkcraft", order, history, passive=False, ignored=[seen]))

    for case, result in zip(batch, replay(program, evaluate, batch)):
        unchanged(case, result)
        if case["job"].get("passive"):
            assert "unanswered" in result["reason"], result
    for result in replay(program, evaluate, controls):
        assert result["title"] == "folkcraft facade", result
        rank = result["ranking"]
        assert rank["pairwise"] == 1 and rank["context"] == 0 and rank["votes"] == 4, result


def combining_accents(program, request, vote, evaluate):
    # A combining accent belongs to the word. Stripping it would turn the
    # weaker spelling hypothesis into an ordinary single-vote family match.
    batch = []
    for spelling in ("mémoire", "me\u0301moire"):
        for order in (("brochures", "memoires"), ("memoires", "brochures")):
            for sign in (1, -1):
                batch.append(request("folkcraft", order, [vote("folkcraft", spelling, sign)]))
            batch.append(request("folkcraft", order, [
                vote(WATCHES[0], spelling, 1), vote(WATCHES[0], "brochure", -1, DAY)]))
    for case, result in zip(batch, replay(program, evaluate, batch)):
        unchanged(case, result)

    # The unaccented family remains eligible on both existing paths.
    pair = ("brochures", "memoires")
    local, opposite = replay(program, evaluate, [
        request("folkcraft", pair, [vote("folkcraft", "memoire", 1)]),
        request("folkcraft", pair, [vote(WATCHES[0], "memoire", 1),
                                    vote(WATCHES[0], "brochure", -1, DAY)])])
    assert local["title"] == opposite["title"] == "folkcraft memoires", (local, opposite)
    assert local["ranking"]["votes"] == 1 and local["ranking"]["context"] > 0, local
    assert opposite["ranking"]["votes"] == 2 and opposite["ranking"]["pairwise"] == 1, opposite


def unilateral_exploration(program, request, vote, evaluate):
    # A possible alias without an opposing candidate must not make an
    # otherwise novel story ineligible for its original exploration bonus.
    history = [vote(topic, word, sign, seconds) for topic in ("rust", "engraving")
               for word, sign, seconds in (("color", 1, 21), ("flavor", -1, 41))]
    result, = replay(program, evaluate, [request("rust", ["colour", "events"], history)])
    assert result["title"] == "rust colour", result
    rank = result["ranking"]
    assert rank["explore"] == 4 and rank["pairwise"] == rank["context"] == 0, result

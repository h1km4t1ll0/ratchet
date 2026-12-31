"""Private ordered pairs with independent evidence for both roles."""
import json


def run(program, request, vote, evaluate):
    # The marginal votes for each gem and shape sum to zero. A preference
    # for any one of these words alone cannot explain the crossed choices.
    sources = ("solstice", "equinox")
    cells = [("emerald", "pendant", 1), ("emerald", "brooch", -1),
             ("sapphire", "pendant", -1), ("sapphire", "brooch", 1)]

    def matrix(sign=1, subset=cells):
        return [vote(topic, f"{gem} {shape}", sign * direction)
                for topic in sources for gem, shape, direction in subset]

    def contest(query, order, history):
        case = request(query, order, history)
        case["compare"] = True
        return case

    def replay(batch):
        for scores, row in evaluate(program, batch):
            assert len(scores) == 2 and scores[0] == scores[1], scores
            assert len(row["alternatives"]) == 1, row
            text = json.dumps(row).lower()
            assert not any(word in text for word in (*sources, "learned:", "local:")), row
            yield row

    positive = []
    for query, left, right in (
        ("silverwork", "emerald faceted pendants", "emerald faceted brooches"),
        ("silverwork", "sapphire engraved enamel brooches", "sapphire engraved enamel pendants"),
        ("silverwork", "emerald with pendants", "emerald with brooches"),
        ("silverwork emerald", "pendants", "brooches"),
        ("silverwork emerald", "engraved pendants", "engraved brooches"),
        ("silverwork brooches", "sapphires", "emeralds"),
    ):
        for sign in (-1, 1):
            for order in ([left, right], [right, left]):
                positive.append((contest(query, order, matrix(sign)), f"{query} {left if sign > 0 else right}"))
    # A known format or concept may serve as an endpoint. Its own
    # marginal evidence is balanced, just like that of a private word.
    for a, b in (("interview", "review"), ("portrait", "landscape")):
        labels = [(a if gem == "emerald" else b, shape, sign) for gem, shape, sign in cells]
        for sign in (-1, 1):
            order = ["brooches", "pendants"]
            target = "pendants" if sign > 0 else "brooches"
            for query, prefix in ((f"silverwork {a}", ""), ("silverwork", f"{a} faceted ")):
                case = contest(query, [prefix + word for word in order], matrix(sign, labels))
                positive.append((case, f"{query} {prefix}{target}"))

    for (_, expected), row in zip(positive, replay([case for case, _ in positive])):
        assert row["title"] == expected, (expected, row)
        rank = row["ranking"]
        assert rank["context"] > 0 and rank["pairwise"] > 0 and rank["explore"] == 0, row

    history = matrix()
    reversed_history = matrix(subset=[(b, a, -s) for a, b, s in cells])
    qualified = "emerald faceted pendants"
    negatives = [
        ("silverwork", qualified, matrix(subset=cells[:3])),  # missing the opposite corner
        ("silverwork", qualified, history + reversed_history),
        ("silverwork", qualified, history[:4]),  # one observation per pair
        ("silverwork", "emerald", history),
        ("silverwork", "pendants", history),
        ("silverwork", "pendants faceted emerald", history),
        ("silverwork", "emerald brilliant faceted enamel pendants", history),
        ("silverwork", "emerald faceted pendants enamel brooches", history),
        ("silverwork", "emerald without pendants", history),
        ("silverwork", "emerald private pendants", history),
        ("silverwork", "emerald passwordreset pendants", history),
        ("silverwork", "emerald therapy pendants", history),
        ("silverwork", "emerald 2027 pendants", history),
        ("silverwork", "emerald unlike pendants", history),
        ("silverwork", "emerald versus pendants", history),
        ("silverwork", "emerald interview pendants", history),
        ("silverwork versus emerald", "pendants", history),
        ("silverwork", "emerald emerald faceted pendants", history),
        ("silverwork emerald", "pendants brooches", history),
        ("silverwork emerald", "engraved enamel pendants", history),
        ("silverwork emerald", "entirely unrelated pieces before pendants", history),
        ("silverwork emerald", "versus pendants", history),
        ("silverwork emerald", "against pendants", history),
        ("silverwork emerald", "unlike pendants", history),
        ("silverwork emerald", "pendants versus rivets", history),
        ("silverwork emerald pendant", "brooches", history),
        ("silverwork sapphire", "pendants", history + reversed_history),
        ("emerald", "pendants", history),  # no intact multiword query
    ]
    batch = [contest(topic, order, votes) for topic, phrase, votes in negatives
             for order in ([phrase, "rivets"], ["rivets", phrase])]
    for case, row in zip(batch, replay(batch)):
        assert row["title"] == case["web"][0]["title"], (case, row)
        assert not any(row["ranking"][name] for name in ("pairwise", "context", "explore")), row
    print(f"PASS  qualified pairs on {len(positive)} directions and {len(batch)} abstention controls")

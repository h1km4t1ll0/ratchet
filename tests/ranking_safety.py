"""Private transfer regressions against the real Radar selection boundary."""
import json


DAY = 86400


def run(program, request, vote, evaluate):
    # Both training queries and the marker in each rated headline belong to
    # the private snapshot. None are present in a public candidate.
    topics = ("larkspurfjord", "aldermeadow")
    marker = "ochrebeacon"

    def feedback(positive, negative, sign=1):
        return [vote(topic, f"{word} {marker}{index}", direction)
                for index, topic in enumerate(topics)
                for word, direction in ((positive, sign), (negative, -sign))]

    def replay(batch):
        output = evaluate(program, batch)
        for scores, receipt in output:
            if scores:
                assert len(scores) == 2 and scores[0] == scores[1], scores
            text = json.dumps(receipt, ensure_ascii=False).lower()
            assert not any(word in text for word in (*topics, marker, "learned:")), receipt
            assert "matchedQuery" not in receipt
        return [row for _, row in output]

    def contest(history, options, **kwargs):
        case = request("ceramics", options, history, **kwargs)
        if not kwargs:
            case["compare"] = True
        return case

    # Exact words tie. The third pair has identical single-word evidence
    # in both directions. Only the order of the adjacent words predicts it.
    pairs = [
        ("woodcut", "stencil", "woodcuts", "stencils"),
        ("фреска", "открытка", "фресками", "открытками"),
        ("watch tower", "tower watch", "watch towers", "tower watches"),
    ]
    for good, bad, a, b in pairs:
        left, right = feedback(good, bad), feedback(good, bad, -1)
        # Interleave two owners and an empty snapshot in one driver process.
        # Neither profile may survive a change of request.
        batch = [contest(left, [b, a]), contest(right, [a, b]), contest([], [b, a]),
                 contest(left, [a, b]), contest(right, [b, a]), contest(left, [b, a])]
        rows = replay(batch)
        assert rows[0] == rows[-1]
        for result, target, case in zip(rows, [a, b, b, a, b, a], batch):
            assert result["title"] == f"ceramics {target}", result
            assert len(result["alternatives"]) == 1
            rank = result["ranking"]
            assert rank["semantic"] == rank["explore"] == 0
            if not case["job"]["history"]:
                assert not any(rank.values())
            else:
                assert rank["pairwise"] > 0 and rank["context"] > 0, result
                assert rank["pairs"] > 0 and rank["votes"] == 4, result
                assert not any(term in result["reason"].lower() for term in (good, bad)), result

    # Deleting one of the two chats removes corroboration. A repeated
    # token within one headline cannot repair it, nor can old votes with
    # too little weight. Balanced contradictory histories must abstain.
    votes = feedback("woodcut", "stencil")
    opposite = feedback("woodcut", "stencil", -1)
    options = ["stencils", "woodcuts"]
    weak = [votes[:2], [vote(topics[0], "woodcut woodcut woodcut", 1)],
            votes + [dict(row, title=row["title"] + " reversed") for row in opposite],
            votes + [dict(row, title=row["title"] + " revised", age=4 * DAY) for row in opposite],
            [dict(row, age=21 * DAY) for row in votes],
            [dict(row, age=220 * DAY) for row in votes]]
    batch = [contest(rows, order) for rows in weak for order in (options, options[::-1])]
    phrase = feedback("watch tower", "tower watch")
    batch.extend([contest(phrase, [word, "slates"]) for word in
                  ("watch with towers", "tower with watches", "watches", "towers")])
    batch.append(contest(votes, ["slates", "without woodcuts"]))
    for case, result in zip(batch, replay(batch)):
        assert result["title"] == case["web"][0]["title"] and result["alternatives"], result
        assert all(result["ranking"][k] == 0 for k in ("pairwise", "context", "explore")), result

    deleted, disabled, retained = replay([
        contest([], options), contest(votes, options, rankRatings=False, ratedTitles=[]),
        contest(votes, options, rankRatings=False, ratedTitles=[v["title"] for v in votes])])
    assert disabled == retained == deleted and deleted["title"] == "ceramics stencils"

    # Explicit title rules stay literal even when the learned family matches.
    lowered, boosted, hidden, singular = replay([
        contest(votes, options, preference=dict(mode=mode, term=term))
        for mode, term in (("lower", "Woodcuts"), ("boost", "stencils"),
                           ("hide", "woodcuts"), ("hide", "woodcut"))])
    for row in (lowered, boosted, hidden):
        assert row["title"] == "ceramics stencils", row
    assert lowered["alternatives"] and boosted["alternatives"]
    assert not any(boosted["ranking"].values()) and "stencils" not in boosted["reason"].lower()
    assert hidden["hidden"] == 1 and not hidden["alternatives"]
    assert singular["title"] == "ceramics woodcuts" and singular["alternatives"]

    # A learned favorite cannot return through an admission veto.
    stale, future, unrelated, blocked, recent, repeated_url, rated_on = [
        contest(votes, options, instant=True, recentTitles=[]) for _ in range(7)]
    stale["web"][1]["created_at_i"] -= 7 * DAY
    future["web"][1]["created_at_i"] += 1
    unrelated["web"][1]["title"] = "lacemaking woodcuts"
    blocked["job"]["exclude"] = [blocked["web"][1]["url"]]
    recent["job"]["recentTitles"] = ["CERAMICS: WOODCUTS"]
    repeated_url["web"][1]["url"] = repeated_url["web"][0]["url"]
    rated_on["job"]["history"] = votes + [vote("ceramics", "woodcuts", 1)]
    rated = contest(votes, options, rankRatings=False, ratedTitles=["Ceramics Woodcuts"])
    for row in replay([stale, future, unrelated, blocked, recent, repeated_url, rated_on, rated]):
        assert row["title"] == "ceramics stencils" and not row["alternatives"], row
    print("PASS  private word families, adjacent phrases, corroboration, deletion and admission vetoes")
    caution(program, request, vote, evaluate)


def caution(program, request, vote, evaluate):
    def results(cases):
        return [r for _, r in evaluate(program, cases)]

    history = [vote(topic, word, direction) for topic in ("rust", "python")
               for word, direction in (("guide", 1), ("opinion", -1))]
    denied = ["not a tutorial", "not about tutorials", "не про руководство",
              "not hands on", "not a guide"]
    batch = [request("ceramics", ["slates", word], history) for word in denied]
    batch.extend([
        request("ceramics", ["slates", "online casino"],
                [vote(topic, "online workshop", 1) for topic in ("rust", "python")]),
        request("ceramics", ["slates", "online workshop"],
                [vote(topic, "online tournament", 1) for topic in ("rust", "python")]),
        request("ceramics", ["slates", "guide"],
                [vote("rust", "corrosion guide", 1), vote("python", "snake guide", 1)]),
        request("ceramics", ["slates", "woodcuts"],
                [vote("rust", "woodcut", 1), vote("rust", "WOODCUT", 1)]),
        request("ceramics", ["slates", "woodcuts"], [vote("music", "woodcut", 1)] +
                [vote(topic, "woodcut", 1, 200 * DAY) for topic in ("rust", "python")]),
        request("rust", ["editorial", "Рython compiler"], []),  # Cyrillic first letter
    ])
    for case, row in zip(batch, results(batch)):
        assert row["title"] == case["web"][0]["title"] and len(row["alternatives"]) == 1, row

    positive, alternate, mixed = results([
        request("ceramics", ["slates", "not only a tutorial"], history),
        request("python snakes", ["compiler examples", "reptile habitats"], []),
        request("rust", ["editorial", "новые компиляторы"], []),
    ])
    assert positive["title"].endswith("not only a tutorial") and positive["ranking"]["pairwise"] > 0
    assert alternate["title"].endswith("reptile habitats") and alternate["ranking"]["semantic"] == 1
    assert mixed["title"].endswith("новые компиляторы") and mixed["ranking"]["semantic"] == 3

    # An expired exact term cannot mask novelty. A disputed concept or an
    # already seen inflection cannot earn an uncertainty bonus.
    local = [vote("ceramics", "guide", 1), vote("ceramics", "opinion", -1)]
    disputed = [vote("rust", "woodcut prints", 1), vote("rust", "woodcut tools", -1)]
    fresh, expired, contested, familiar, novel = results([
        request("ceramics", ["tutorial"], local),
        request("ceramics", ["tutorial"], local + [vote("music", "tutorial", 1, 220 * DAY)]),
        request("rust", ["tutorial"], [vote("rust", "guide", 1), vote("rust", "handbook", -1)]),
        request("rust", ["woodcuts"], disputed), request("rust", ["sketches"], disputed),
    ])
    sensitive, = results([request("rust", ["password"], disputed)])
    assert "password" not in sensitive["reason"].lower(), sensitive
    assert fresh == expired and fresh["ranking"]["explore"] > 0
    assert contested["ranking"]["explore"] == familiar["ranking"]["explore"] == 0
    assert novel["ranking"]["explore"] > 0
    print("PASS  ambiguity, negation, qualified phrases, duplicates and disputed exploration")

    # Other chats should not win a disputed transfer against a strong
    # contrary vote from this watch. One correction can stop the transfer,
    # but still cannot teach a new direction by itself.
    elsewhere = [vote(topic, word, direction) for topic in ("rust", "python")
                 for word, direction in (("woodcut", 1), ("stencil", -1))]
    correction = [vote("ceramics", "woodcut collection", -1), vote("ceramics", "stencil gallery", 1)]
    reinforced = [vote("ceramics", "woodcut selection", -1), vote("ceramics", "stencil pieces", 1)]
    orders = [["woodcuts", "stencils"], ["stencils", "woodcuts"]]
    aged = [dict(row, age=120 * DAY) for row in elsewhere]
    for order in orders:
        before, corrected, changed, other = results([
            request("ceramics", order, elsewhere),
            request("ceramics", order, correction + elsewhere),
            request("ceramics", order, reinforced + correction + aged),
            request("ceramics", order, [dict(v, query="music") for v in correction] + elsewhere),
        ])
        assert before["title"] == other["title"] == "ceramics woodcuts", (before, other)
        assert corrected["title"] == "ceramics " + order[0], corrected
        assert all(corrected["ranking"][name] == 0 for name in ("pairwise", "context", "explore")), corrected
        assert changed["title"] == "ceramics stencils" and changed["ranking"]["context"] > 0, changed
    print("PASS  local corrections stop cross-chat family transfer before retraining")

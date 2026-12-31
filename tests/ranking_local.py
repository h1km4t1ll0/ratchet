"""One clearly rated family can carry to an inflection on this watch only."""
import json


DAY = 86400


def run(program, request, vote, evaluate):
    query = "pottery"

    def contest(rows, options, **kwargs):
        return request(query, options, rows, **kwargs)

    def results(cases):
        for case, (_, row) in zip(cases, evaluate(program, cases)):
            assert len(row["alternatives"]) == len(case["web"]) - 1, row
            assert "local:" not in json.dumps(row), row
            yield row

    # Inflections avoid an exact lexical hit. The inactive watch must
    # not inherit even a single vote. Reverse selection in both languages.
    forms = [("kilnwork", "stoneware", "kilnworks", "stonewares"),
             ("мозаика", "статуэтка", "мозаиками", "статуэтками")]
    for first, second, a, b in forms:
        for sign in (-1, 1):
            votes = [vote(query, first, sign), vote(query, second, -sign)]
            orders = [[a, b], [b, a]]
            cases = [contest(history, order) for order in orders for history in (votes, votes[::-1])]
            for row in results(cases):
                assert row["title"] == f"{query} {a if sign == 1 else b}", row
                assert row["ranking"]["context"] > 0 and row["ranking"]["pairwise"] > 0, row
                assert row["ranking"]["explore"] == 0, row
            other = [vote("glasswork", first, sign), vote("glasswork", second, -sign)]
            for row in results([contest(other, order) for order in orders]):
                assert not any(row["ranking"].values()), row

    # No local feature for an undated, old, ambiguous, or disputed cue.
    # Topic-level votes may still affect both headlines equally.
    liked = vote(query, "kilnwork", 1)
    undated = liked.copy()
    del undated["age"]
    options = ["stonewares", "kilnworks"]
    unsupported = [[undated], [dict(liked, age=15 * DAY)], [dict(liked, query="Pottery")],
                   [vote(query, "not kilnwork", 1)], [vote(query, "private kilnwork", 1)],
                   [vote(query, "kilnwork terracotta", 1)],
                   [liked, vote("glasswork", "kilnwork", -1)],
                   [liked, vote(query, "kilnwork revised", -1)]]
    cases = [contest(history, options) for history in unsupported]
    cases += [contest([liked], options, rankRatings=False, ratedTitles=[]),
              contest([liked], ["stonewares", "without kilnworks"]),
              contest([vote(query, "article", 1)], ["stonewares", "articles"])]
    for row in results(cases):
        assert row["title"] == "pottery stonewares", row
    fresh, negative, deleted = results([contest([liked], options),
                                       contest([dict(liked, vote=-1)], options[::-1]),
                                       contest([], options)])
    assert fresh["title"] == "pottery kilnworks" and fresh["ranking"]["context"] > 0, fresh
    assert negative["title"] == deleted["title"] == "pottery stonewares", negative
    boundary, repeated, ambiguous = results([
        contest([dict(liked, age=15 * DAY - 1)], options),
        contest([vote(query, "kilnwork kilnwork", 1)], options),
        contest([liked, vote(query, "stoneware", -1)], ["kilnworks stonewares"]),
    ])
    assert boundary["title"] == repeated["title"] == fresh["title"]
    assert 0 < boundary["ranking"]["context"] < fresh["ranking"]["context"]
    assert repeated["ranking"] == fresh["ranking"]
    assert all(ambiguous["ranking"][name] == 0 for name in ("pairwise", "context", "explore"))
    # A generic domain coordinate must not inherit the entire reward
    # of a one-off title, making an unmatched headline equally attractive.
    for domain in ("rust", "photography", "садоводство"):
        for direction in (1, -1):
            order = ["events", "kilnworks"] if direction > 0 else ["kilnworks", "events"]
            only = request(domain, order, [vote(domain, "kilnwork", direction)])
            row, = results([only])
            assert row["title"] == f"{domain} {order[1]}", row
    # A weak, dated trace of the same preference cannot cancel the
    # fresh vote. Stronger agreement goes through the full vocabulary.
    for sign in (-1, 1):
        for days in (15, 42, 43, 120, 210):
            history = [vote("rust", "kilnwork", sign),
                       vote("rust", "kilnwork earlier", sign, days * DAY)]
            order = ["events", "kilnworks"] if sign > 0 else ["kilnworks", "events"]
            # Keep exploration out of this comparison of learned scores.
            case = request("rust", order, history, preference=dict(mode="hide", term="unrelated"))
            row, = results([case])
            assert row["title"] == "rust " + order[1], (days, row)
        many = [vote("photography", f"kilnwork {i}", sign) for i in range(3)]
        case = request("photography", order, many, preference=dict(mode="hide", term="unrelated"))
        row, = results([case])
        assert row["title"] == "photography " + order[1], row
    print("PASS  sparse same-watch inflections, ambiguity, conflict, recency and deletion")

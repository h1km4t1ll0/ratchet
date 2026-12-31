"""Private, non-adjacent title preferences with balanced individual words."""


def run(program, request, vote, evaluate):
    # The bird, setting and medium each occur equally often on both sides.
    # No adjacent word pair predicts a vote. Change the setting at test time.
    rows = []
    for query, setting in (("drawing", "marsh"), ("crafts", "river")):
        for bird, medium, sign in [
            ("heron", "carving", 1), ("heron", "mural", -1),
            ("falcon", "carving", -1), ("falcon", "mural", 1),
        ]:
            rows.append(vote(query, f"{bird} {setting} {medium}", sign))

    cases = []
    for direction in (1, -1):
        history = [dict(row, vote=direction * row["vote"]) for row in rows]
        for bird, preference in (("herons", direction), ("falcons", -direction)):
            for reverse in (False, True):
                pair = [f"{bird} meadow carvings", f"{bird} meadow murals"]
                wanted = pair[0 if preference > 0 else 1]
                cases.append((request("sculpture", pair[::-1] if reverse else pair, history), wanted))
    results = evaluate(program, [job for job, _ in cases])
    for (_, result), (_, wanted) in zip(results, cases):
        assert result["title"] == "sculpture " + wanted, (wanted, result)
        assert result["ranking"]["pairwise"] > 0 and result["ranking"]["context"] > 0, result
        assert "interactions:" not in result["reason"] and "marsh" not in result["reason"]

    # Rank a neutral headline first. The second headline must not move
    # ahead on missing, stale, contradicted or non-independent evidence.
    neutral = "otters canyon mosaics"
    target = "herons meadow carvings"

    def control(history, title=target, **options):
        return request("sculpture", [neutral, title], history, **options)

    controls = [
        control(rows[:4]),
        control(rows[:4] * 2),
        control([dict(row, title=row["title"].replace("river", "marsh")) for row in rows]),
        control([dict(row, title=row["title"].replace("marsh", "falcon" if "heron" in row["title"] else "heron"))
                 for row in rows]),
        control([dict(row, age=20 * 86400) for row in rows]),
        control(rows + [dict(row, title=row["title"].replace("marsh", "forest"), vote=-row["vote"])
                        for row in rows[:4]]),
        control([row for i, row in enumerate(rows) if i != 7] + [vote("travel", "local news", 1)]),
        control(rows, rankRatings=False, ratedTitles=[]),
        control(rows, preference={"mode": "hide", "term": "carvings"}),
    ]
    for title in [
        "herons", "carvings", "herons carvings", "carvings meadow herons",
        "herons falcons carvings", "herons herons carvings",
        "herons with carvings", "herons versus carvings", "herons without carvings",
        "herons meadow summer carvings", "herons password carvings",
    ]:
        controls.append(control(rows, title))
    for job, (_, result) in zip(controls, evaluate(program, controls)):
        assert result["title"] == "sculpture " + neutral, (job, result)
    print(f"PASS  {len(cases)} balanced endpoint preferences, {len(controls)} abstention controls")

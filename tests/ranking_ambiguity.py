"""Contradictory candidate and training headlines at Radar's selection boundary."""


def run(program, request, vote, evaluate):
    history = [vote(topic, phrase, sign) for topic in ("gardening", "music")
               for phrase, sign in (("guide", 1), ("opinion", -1))]
    # A public headline can still be eligible without earning a boost. Exercise
    # both an exact liked token and a format that transfers across languages.
    disputed = [
        ("ceramics", "isn't a guide"),
        ("ceramics", "doesn’t include a tutorial"),
        ("ceramics", "you won't find a tutorial"),
        ("ceramics", "can't offer a guide"),
        ("ceramics", "never a tutorial"),
        ("ceramics", "никаких инструкций"),
        ("ceramics", "нет руководства"),
        ("ceramics", "гайд? вовсе нет"),
        ("python", "snake habitat development guide"),
        ("питон", "код окраски рептилии tutorial"),
        ("rust", "corrosion resistance code guide"),
        ("java", "coffee development tutorial"),
        ("docker", "shipping containers guide"),
        ("docker", "shipping cargo guide"),
        ("python", "reptile life cycle and Snake game tutorial"),
    ]
    controls = [
        ("ceramics", "isn’t just a tutorial"),
        ("ceramics", "не только руководство"),
        ("ceramics", "a guide that won awards"),
        ("python", "isn't a snake programming tutorial"),
        ("питон", "не про змей programming tutorial"),
        ("python", "Snake game programming tutorial"),
        ("python", "snake_case coding guide"),
        ("rattle", "toy compiler tutorial"),
        ("rust", "game engine tutorial"),
        ("rust", "bare metal development guide"),
        ("docker", "ship containers with kubernetes tutorial"),
        ("docker", "shipping containers on linux tutorial"),
    ]
    for options, positive in ((disputed, False), (controls, True)):
        cases = [request(topic, order, history) for topic, phrase in options
                 for order in (["events", phrase], [phrase, "events"])]
        for case, (_, row) in zip(cases, evaluate(program, cases)):
            titles = [item["title"] for item in case["web"]]
            actual = [row["title"]] + [item["title"] for item in row["alternatives"]]
            assert sorted(actual) == sorted(titles), row
            if positive:
                assert not row["title"].endswith(" events"), row
                assert row["ranking"]["pairwise"] > 0, row
            else:
                assert actual == titles, row
                if not row["title"].endswith(" events"):
                    assert not any(row["ranking"].values()), row

    # Liking an ambiguous headline should not teach a positive token or format.
    tainted = [vote(topic, phrase, 1) for topic, phrase in disputed]
    for word in ("guide", "tutorial", "руководство"):
        case = request("weaving", ["events", word], tainted)
        (_, row), = evaluate(program, [case])
        assert row["title"] == "weaving events" and row["alternatives"], row
        assert not any(row["ranking"].values()), row
    # A qualified alternate watch must still prefer its own sense. An
    # ambiguous cue can neither override a user's rule nor undo a veto.
    boost = dict(mode="boost", term="guide")
    refused = [vote(topic, "guide", -1) for topic in ("music", "gardening")]
    pair = ["events", "isn't a guide"]
    examples = [
        request("python snake", ["game", "habitats"], []),
        request("docker shipping containers", ["on Linux", "at sea"], []),
        request("ceramics", pair, history, preference=boost),
        request("ceramics", pair, refused, preference=boost, learned=True),
    ]
    animal, freight, manual, veto = [row for _, row in evaluate(program, examples)]
    assert animal["title"].endswith(" habitats") and animal["alternatives"], animal
    assert freight["title"].endswith(" at sea") and freight["alternatives"], freight
    assert manual["title"].endswith(pair[1]) and "title rule raised" in manual["reason"], manual
    assert not any(manual["ranking"].values()), manual
    assert veto["title"] == "ceramics events" and not veto["alternatives"], veto
    print("PASS  mixed senses, contractions, Russian negation and affirmative controls")

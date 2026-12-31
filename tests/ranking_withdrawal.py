"""Frozen synthetic replays of personal cues before and after withdrawal.

The two articles are already available to selection. Consent cases concern
ratings and passive impressions only. No search grant is simulated here.
"""


# For phrases, each component occurs equally often on both sides within
# each source. Only the combination carries directional evidence.
CONTRASTS = (
    ("collectibles", ("printmaking", "illustration"),
     ("aquatint",), ("monotype",),
     ("aquatints", "monotypes"), ("folios", "mounts"),
     ("without aquatints", "without monotypes")),
    ("рукоделие", ("вышивка", "вязание"),
     ("салфетка",), ("скатерть",),
     ("салфетки", "скатерти"), ("фартуки", "пледы"),
     ("без салфеток", "без скатертей")),
    ("woodcraft", ("furniture", "carpentry"),
     ("walnut frame", "birch carving"), ("birch frame", "walnut carving"),
     ("walnut frames", "birch frames"), ("walnut benches", "birch benches"),
     ("without walnut frames", "without birch frames")),
    ("керамика", ("посуда", "гончарство"),
     ("синяя ваза", "красная чаша"), ("красная ваза", "синяя чаша"),
     ("синие вазы", "красные вазы"), ("синие кувшины", "красные кувшины"),
     ("без синих ваз", "без красных ваз")),
)


def cases(request, vote):
    for topic, sources, positive, negative, held_out, unrelated, negated in CONTRASTS:
        for index, direction in enumerate((1, -1)):
            def chat(source):
                return [vote(source, word, sign)
                        for terms, sign in ((positive, direction), (negative, -direction))
                        for word in terms]

            first, second = map(chat, sources)
            history = first + second
            opposite = [dict(row, vote=-row["vote"], title=row["title"] + " II") for row in history]
            duplicated = [dict(row, title=row["title"].upper()) for row in first]
            titles = [row["title"] for row in history]

            def contest(group, pair, ratings, target=None, **options):
                for order in (pair, pair[::-1]):
                    row = request(topic, order, ratings, **options)
                    expected = order[0] if target is None else target
                    yield group, f"{topic} {expected}", row

            # Both directions must be learnable before deletion. With one
            # source left, neither repeated copies nor old disabled votes
            # should let the selector continue the cross-watch preference.
            group = "confirmed phrase" if len(positive) > 1 else "confirmed family"
            yield from contest(group, held_out, history, held_out[index])
            yield from contest("control deleted", held_out, first)
            yield from contest("control replay copy", held_out, first + duplicated)
            yield from contest("control ratings off", held_out, history,
                               rankRatings=False, ratedTitles=titles)
            yield from contest("control unsupported", unrelated, history)
            yield from contest("control negated", negated, history)
            yield from contest("control disputed", held_out, history + opposite)

            # Isolate permission from evidence. A measured unanswered
            # impression can break a tie only after passive opt-in. Reverse
            # the ignored title independently of candidate order.
            # For a phrase, the ignored story shares only the distinctive
            # modifier. The common noun would penalize both candidates.
            impression = unrelated[index] if len(positive) > 1 else held_out[index]
            seen = dict(site=history[0]["site"], query=sources[0], age=2 * 86400,
                        title=f"{sources[0]} {impression}", opened=False, responded=False)
            yield from contest("control no opt-in", held_out, [], ignored=[seen])
            yield from contest("control passive off", held_out, [], ignored=[seen], passive=False)
            yield from contest("passive enabled", held_out, [], held_out[1 - index],
                               ignored=[seen], passive=True)

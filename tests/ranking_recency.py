"""Measure correction of one title cue without forgetting unrelated evidence."""
DAY = 86400


def run(program, request, vote, evaluate):
    def pairs(left, right, age, size, reverse=False):
        return [vote("gardening", f"{name} sample{index}", -sign if reverse else sign, age)
                for index in range(size)
                for name, sign in ((left, 1), (right, -1))]

    # Eight five-week-old opinions can drown out a real change in two
    # fresh votes. A correction can name an alias of the old title term.
    for left, right, a, b, first, second, n in (
        ("guide", "opinion", "guide", "opinion", "guide", "opinion", 1),
        ("guide", "opinion", "tutorial", "essay", "guide", "opinion", 1),
        ("guide", "opinion", "tutorial", "essay", "руководство", "мнение", 1),
        ("miniature", "broadsheet", "miniature", "broadsheet", "miniatures", "broadsheets", 2),
    ):
        for reverse in (False, True):
            old = pairs(left, right, 35 * DAY, 8, reverse)
            current = pairs(a, b, DAY, n, not reverse)
            target = first if reverse else second
            other = second if reverse else first
            tests = [request("weaving", order, votes)
                     for order in ([other, target], [target, other])
                     for votes in (current + old, old + current)]
            for _, row in evaluate(program, tests):
                assert row["title"] == "weaving " + target and len(row["alternatives"]) == 1, row

    # An unrelated vote supplies no grounds to discard an interest.
    kept = pairs("guide", "opinion", 35 * DAY, 8) + [vote("music", "concerts", -1)]
    _, row = evaluate(program, [request("weaving", ["essay", "tutorial"], kept)])[0]
    assert row["title"] == "weaving tutorial", row
    # Four old likes exceed one new dislike in raw mass. The fresh
    # negative still forbids a semantic boost once the old cue retires.
    for count in (3, 4, 8, 16):
        history = [vote("gardening", "aperture today", -1)] + [
            vote("gardening", f"aperture old{i}", 1, 28 * DAY) for i in range(count)]
        query = request("photography", ["aperture"], history)
        _, row = evaluate(program, [query])[0]
        rank = row["ranking"]
        assert rank["semantic"] == rank["explore"] == 0, row
        assert rank["pairwise"] <= 0 and rank["context"] <= 0, row
    # Merely waiting cannot reactivate the older direction. An unrelated
    # fresh vote must not reset the clock for this pair of preferences.
    for days in (0, 7, 14, 15, 16, 28, 60, 120, 165, 190, 210):
        recent = pairs("guide", "opinion", days * DAY, 1, True)
        earlier = pairs("guide", "opinion", (40 + days) * DAY, 8)
        history = [vote("music", "concerts", -1)] + recent + earlier
        _, row = evaluate(program, [request("geology", ["guide", "opinion"], history)])[0]
        assert row["title"] == "geology opinion", (days, row)
    expired = [dict(v, age=v["age"] + 2 * DAY) for v in recent + earlier]
    _, row = evaluate(program, [request("geology", ["guide", "opinion"], expired)])[0]
    assert row["title"] == "geology guide" and not any(row["ranking"].values()), row
    # The leading raw lexical word can tie the active winner even though
    # the owner has since corrected the first one through an alias.
    for sign in (-1, 1):
        active = [vote("woodland", "tutorial", -sign), vote("woodland", "stencil", sign)]
        history = active + [vote("woodland", f"guide event{i}", sign, 42 * DAY) for i in range(4)]
        for title in ("guide stencil", "stencil guide"):
            _, row = evaluate(program, [request("pottery", [title], history)])[0]
            assert "guide" not in row["reason"] and "stencil" in row["reason"], row

    # A disputed older title cannot cancel a later explicit negative.
    for denial in ("not", "without", "isn’t"):
        history = [vote("woodland", "aperture", -1)] + [
            vote("woodland", f"{denial} aperture event{i}", 1, 28 * DAY) for i in range(4)]
        _, row = evaluate(program, [request("photography", ["aperture"], history)])[0]
        assert row["ranking"]["semantic"] == 0 and row["ranking"]["context"] < 0, row
    # When the same headline was rated in several chats the selected
    # time must come from the newest duplicate, independent of input order.
    earlier = pairs("guide", "opinion", 40 * DAY, 8)
    update = pairs("guide", "opinion", DAY, 1, True)
    duplicate = [dict(row, age=40 * DAY) for row in update]
    for history in (update + earlier + duplicate, duplicate + earlier + update):
        _, row = evaluate(program, [request("geology", ["guide", "opinion"], history)])[0]
        assert row["title"] == "geology opinion", row
    print("PASS  recent corrections across exact words, aliases and families independent of row order")

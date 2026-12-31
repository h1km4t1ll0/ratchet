"""Fixed full-selector contrasts for new vocabulary and consent boundaries."""
import hashlib
import json
from pathlib import Path
import runpy


def run(program, request, vote, evaluate):
    folder = Path(__file__).resolve().parent
    data = json.loads((folder / "ranking_unseen.json").read_text())
    print("New vocabulary vs full Radar at", data["source"][:12])
    print("Dependent replays. Control hits measure source order. Unchanged includes shared misses.")
    print("group                       n   before   after  gains  losses  unchanged")
    totals = {}
    for suite, frozen in data["suites"].items():
        cases = runpy.run_path(str(folder / f"ranking_{suite}.py"))["cases"]
        rows = list(cases(request, vote))
        payload = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
        assert hashlib.sha256(payload).hexdigest() == frozen["cases_sha256"]
        assert len(rows) == len(frozen["first"])
        results = evaluate(program, [query for _, _, query in rows])
        grouped = {}
        for (group, target, query), first, (_, result) in zip(rows, frozen["first"], results):
            titles = [item["title"] for item in query["web"]]
            visible = [result["title"]] + [item["title"] for item in result["alternatives"]]
            assert len(set(titles)) == 2 and target in titles and first in ("0", "1")
            assert sorted(visible) == sorted(titles), (group, visible, titles)
            control = group.startswith("control ")
            if control:
                assert target == titles[0]
            job = query["job"]
            if not job.get("rankRatings", True):
                assert not any(result["ranking"][name] for name in
                               ("pairwise", "context", "explore", "pairs", "votes")), result
            pair = titles[int(first)] == target, result["title"] == target
            grouped.setdefault(group, []).append(pair)
            totals.setdefault("controls" if control else "directional", []).append(pair)
        display(grouped)
    display(totals)


def display(groups):
    for group, values in groups.items():
        before, after = map(sum, zip(*values))
        wins = values.count((False, True))
        losses = values.count((True, False))
        print(f"{group:25s}{len(values):4d}{before:9d}{after:8d}{wins:7d}{losses:8d}{len(values)-wins-losses:11d}")

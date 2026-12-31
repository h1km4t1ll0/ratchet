"""Run with python3 tests/ranking_eval.py and rustc, offline.

This exercises the Rust-compatible bodies of Radar's pure selection functions.
It does not run Rattle proofs, the service, discovery or storage. The small
handwritten contrasts measure fixture behavior only.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
DAY = 86400
NOW = 1_800_000_000
SITE = "news.google.com"


def bodies(path):
    source = (ROOT / path).read_text(encoding="utf-8")
    return re.sub(r"(?m)^[ \t]*(?:#\[(?:derive\(Drop\)|total)\]|ensures [^\n]*\})[ \t]*\n", "", source)


def radar_body(name):
    """Inline only Radar submodules inside the offline Rust driver."""
    def child(match):
        visibility, child_name = match.groups()
        inner = radar_body(f"{name}/{child_name}")
        gate = "use crate::gate;" if child_name in ("vocabulary", "recency", "local", "contrast", "interactions") else ""
        return f"{visibility or ''}mod {child_name} {{\n{gate}\n{inner}\n}}"
    return re.sub(r"(?m)^(pub )?mod (\w+);$", child, bodies(f"src/radar/{name}.rt"))


# Restricted lexical baseline. Both candidates are eligible, same age, same
# source, exact topic in title, no preferences, silence or exploration. Reuse
# the actual decayed lexical votes, including the old admission threshold.
BASELINE = """
pub fn lexical(job: &Value, web: &[Value], profile: &Profile, now: u64) -> Vec<u64> {
    let query = job.field("query").unwrap();
    assert!(profile.rule.is_none() && profile.impressions.is_empty());
    assert!(profile.samples.iter().all(|sample| sample.topic != query));
    let mut scores = Vec::new();
    for row in web {
        let item = article(row, now, true, query, "reference").unwrap();
        assert_eq!(item.site, "news.google.com");
        assert_eq!(item.date, now);
        assert!(interest::matches(query, &item.title));
        let words = terms(&item.title, query);
        let pref = preference(&profile.samples, query, &item.site, &words, &[]);
        let quality = item.base + 8;
        assert_eq!(pref.recent, 0);
        let support = quality + pref.up;
        assert!(gate::radar::radar_pick(true, item.eligible, true, support, pref.down + 24));
        scores.push(support - pref.down);
    }
    scores
}
"""

DRIVER = """
fn main() {
    for line in std::io::stdin().lines() {
        let row = json::parse(&line.unwrap()).unwrap();
        let job = row.get("job").unwrap();
        let json::Value::Array(web) = row.get("web").unwrap() else { panic!() };
        let now = row.get("now").unwrap().number().unwrap();
        let profile = radar::rank::profile(job).unwrap();
        let scores = if row.get("compare").is_ok() {
            radar::rank::lexical(job, web, &profile, now)
        } else { Vec::new() };
        let route = row.field("route").unwrap_or("reference");
        let (receipt, found) = radar::rank::select(job, &[], web, now, route, None, &profile).unwrap();
        assert!(found, "empty selection for {}", job.field("query").unwrap());
        println!("[{:?},{}]", scores, receipt);
    }
}
"""


def compile_radar(directory):
    source = ["#![allow(dead_code)]", "type Res<T> = Result<T, String>;",
              "mod json {", bodies("src/json.rt"), "}", "mod gate {"]
    for name in ("radar", "ranking", "preference"):
        source.extend([f"pub mod {name} {{", bodies(f"gate/src/{name}.rt"), "}"])
    source.extend(["}", "mod radar {", "use crate::json::Value;"])
    radar = bodies("src/radar.rt")
    for name in ("scouting", "instant"):
        source.append(re.search(rf"(?ms)^fn {name}\(.*?^\}}", radar).group())
    for name in ("interest", "vehicle", "rewrite", "semantic", "learning", "bandit", "context", "rank"):
        source.append(f"pub mod {name} {{")
        if name in ("rank", "context"):
            source.append("use crate::gate;")
        source.append(radar_body(name))
        if name == "rank":
            source.append(BASELINE)
        source.append("}")
    source.extend(["}", DRIVER])
    program = Path(directory) / "ranking_eval"
    subprocess.run(["rustc", "--edition", "2021", "-", "-o", program], check=True,
                   input="\n".join(source), text=True, env=dict(os.environ, TMPDIR=directory))
    return program


def vote(query, phrase, sign, age=0):
    return dict(site=SITE, query=query, title=f"{query} {phrase}", vote=sign, age=age)


def request(topic, phrases, history, **options):
    job = dict(token="fixture", query=topic, history=history, exclude=[], scout=True, **options)
    web = [dict(title=f"{topic} {phrase}", url=f"https://{SITE}/rss/articles/fixture{i}",
                site=SITE, excerpt="", created_at_i=NOW) for i, phrase in enumerate(phrases)]
    return dict(job=job, web=web, now=NOW)


def evaluate(program, requests):
    lines = "".join(json.dumps(item, ensure_ascii=False) + "\n" for item in requests)
    output = subprocess.run([program], input=lines, encoding="utf-8", stdout=subprocess.PIPE,
                            check=True, timeout=15)
    rows = [json.loads(line) for line in output.stdout.splitlines()]
    assert len(rows) == len(requests)
    for _, result in rows:
        rank = result["ranking"]
        assert set(rank) == {"semantic", "pairwise", "context", "explore", "pairs", "votes"}
        assert 0 <= rank["votes"] <= 30 and 0 <= rank["pairs"] <= 225
        assert abs(rank["pairwise"]) <= 12 and abs(rank["context"]) <= 6
        assert 0 <= rank["semantic"] <= 6 and 0 <= rank["explore"] <= 4
    return rows


# Training and test phrases are paired by hypothetical preference. Reverse
# both the owner's preference and the input order independently for every row.
# Include repeated words, unsupported synonyms, and a switch in intent with
# no new votes. The last case intentionally makes the training signal stale.
CONTRASTS = [
    ("repeat", "guide", "opinion", "astronomy", "guide to winter", "opinion on winter"),
    ("repeat", "security", "speed", "postgresql", "security today", "speed today"),
    ("transfer", "guide", "opinion", "music", "tutorial", "essay"),
    ("transfer", "research", "interview", "gardening", "experiment", "conversation"),
    ("transfer", "price", "performance", "sqlite", "cost", "latency"),
    ("transfer", "beginners", "advanced", "sailing", "basics", "experts"),
    ("transfer", "инструкция", "мнение", "photography", "handbook", "editorial"),
    ("transfer", "update", "comparison", "кулинария", "релиз", "сравнение"),
    ("transfer", "study", "tutorial", "астрономия", "исследование", "урок"),
    ("transfer", "security", "throughput", "docker", "защита", "скорость"),
    ("unknown", "workshop", "podcast", "cooking", "masterclass", "broadcast"),
    ("unknown", "cartoons", "photographs", "gardening", "drawings", "snapshots"),
    ("drift", "guide", "opinion", "linux", "essay", "tutorial"),
]


def training(positive, negative, sign, age=0):
    return [vote(topic, phrase, direction, age) for topic in ("rust", "python")
            for phrase, direction in ((positive, sign), (negative, -sign))]


def previous_full(name, rows, results):
    # Keep every earlier reference point intact, and separately compare
    # the same requests against the immediate predecessor, including the
    # selected URL and all surviving alternatives after a literal hide.
    data = json.loads((ROOT / "tests/ranking_previous.json").read_text())
    suite = data["suites"][name]
    payload = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(payload).hexdigest() == suite["cases_sha256"]
    orders = suite["order"].split()
    assert len(orders) == len(rows) == len(results)
    outcomes = []
    for (group, target, query), order, (_, after) in zip(rows, orders, results):
        before = [query["web"][int(i)] for i in order]
        visible = [after] + after["alternatives"]
        assert sorted(row["url"] for row in before) == sorted(row["url"] for row in visible), group
        outcomes.append((before[0]["title"] == target, after["title"] == target))
    prior, current = map(sum, zip(*outcomes))
    print("Full selector", name, "vs", data["source"][:12], f"{prior} -> {current}/{len(rows)}",
          "gains", outcomes.count((False, True)), "losses", outcomes.count((True, False)))


def held_out(program):
    cases = []
    for group, left, right, topic, a, b in CONTRASTS:
        for sign in (1, -1):
            history = training(left, right, sign)
            target = f"{topic} {a if sign == 1 else b}"
            for order in ((a, b), (b, a)):
                query = request(topic, order, history)
                query["compare"] = True
                cases.append((group, target, query))
    results = evaluate(program, [query for _, _, query in cases])
    previous_full("held", cases, results)
    metrics = {}
    learned_signals = set()
    for (group, target, query), (scores, result) in zip(cases, results):
        titles = [item["title"] for item in query["web"]]
        baseline = [title for _, title in sorted(zip(scores, titles), key=lambda row: -row[0])]
        actual = [result["title"]] + [item["title"] for item in result["alternatives"]]
        assert sorted(actual) == sorted(titles), (query, result)
        assert (scores[0] == scores[1]) == (group != "repeat"), (group, scores)
        ranking = result["ranking"]
        assert ranking["votes"] == 4 and ranking["explore"] == 0
        if group == "transfer" and ranking["pairwise"] > 0 and ranking["context"] > 0:
            learned_signals.add(target)
        for key in ("total", group):
            metrics.setdefault(key, []).append((baseline.index(target) + 1, actual.index(target) + 1))
    print("Synthetic held-out pairs, both source orders and opposite histories (dependent replays)")
    print("group         n     lexical Hit@1 / MRR     Radar Hit@1 / MRR")
    for key, ranks in metrics.items():
        def summary(column):
            hit = column.count(1) / len(column)
            mrr = sum(1 / rank for rank in column) / len(column)
            return f"{hit:8.3f} / {mrr:.3f}"
        old, new = zip(*ranks)
        print(f"{key:10s} {len(ranks):4d}       {summary(old)}       {summary(new)}")
    assert len(learned_signals) >= 8, "pairwise and reward signals did not transfer to unseen words"
    for key in ("total", "transfer"):
        old, new = zip(*metrics[key])
        assert new.count(1) > old.count(1), key
    assert all(ranks == (1, 1) for ranks in metrics["repeat"])


def contextual(program):
    # This owner prefers guides for programming and essays for photography.
    # Global format counts cancel. Both queries and both formats are new
    # surface forms, so only their domain interactions distinguish the pair.
    history = [vote("rust", "guide", 1), vote("rust", "opinion", -1),
               vote("photography", "guide", -1), vote("photography", "opinion", 1)]
    cases = [request("python", ["essay", "tutorial"], history),
             request("фотография", ["урок", "эссе"], history)]
    for (_, result), target in zip(evaluate(program, cases), ["python tutorial", "фотография эссе"]):
        assert result["title"] == target and result["ranking"]["pairwise"] > 0, result

    # A stale overflow vote must neither influence scores nor suppress the
    # held-out favorite as a duplicate beyond the snapshot boundary.
    history = [vote("rust", f"{word} {index}", sign) for index in range(15)
               for word, sign in (("guide", 1), ("opinion", -1))]
    overflow = history + [vote("music", "tutorial", -1)]
    rows = evaluate(program, [request("music", ["essay", "tutorial"], votes)
                              for votes in (history, overflow)])
    assert rows[0] == rows[1] and rows[0][1]["ranking"]["pairs"] == 225
    assert rows[0][1]["title"] == "music tutorial"
    print("PASS  opposite preferences by domain and bounded 30-vote snapshot")


def close_calls(program):
    # News loses one point every twelve hours. Keep the two candidates in
    # each contest lexically tied, then make the challenger a point older.
    # A tie favors the newer story. Each claimed component has to matter.
    history = training("guide", "opinion", 1)
    pair = request("music", ["headlines", "tutorial"], history)
    explore = request("rust", ["story", "vs peers"], history)
    for row in (pair, explore):
        row["web"][1]["created_at_i"] -= 12 * 3600
    known = request("rust", ["story"], history)
    sparse = request("cinema", ["essay"], [vote("cinema", "events", 1), vote("cinema", "guide", 1)])
    winner, novel, familiar, one = [r for _, r in evaluate(program, [pair, explore, known, sparse])]
    delta = winner["ranking"]
    assert winner["title"] == "music tutorial" and winner["alternatives"][0]["title"] == "music headlines"
    assert delta["semantic"] == delta["explore"] == 0
    assert max(delta["pairwise"], delta["context"]) <= 1 < delta["pairwise"] + delta["context"]
    assert novel["title"] == "rust vs peers" and novel["alternatives"][0]["title"] == "rust story"
    for r in novel, familiar:
        assert all(r["ranking"][k] == 0 for k in ("pairwise", "context", "semantic"))
    assert novel["ranking"]["explore"] > 1 + familiar["ranking"]["explore"]
    # Two lexical ratings, only one usable semantic vector. This must not
    # generate an exploration receipt the store would have to reject.
    assert one["ranking"]["votes"] == 1 and one["ranking"]["explore"] == 0
    print("PASS  pairwise margin, contextual reward and relative confidence each change a winner")


def controls(program):
    # Exercise selection after a private override, duplicate check or
    # topical admission veto. A trained favorite still has to be eligible.
    history = training("guide", "opinion", 1)
    pair = ["tutorial", "essay"]
    unrelated = request("music", pair, history)
    unrelated["web"][0]["title"] = "astronomy guide"
    tests = [request("music", pair, history, preference=dict(mode=mode, term=term))
             for mode, term in (("lower", "tutorial"), ("boost", "essay"), ("hide", "tutorial"))]
    tests.extend([unrelated, request("music", pair, [], rankRatings=False, ratedTitles=["Music Tutorial"])])
    lowered, boosted, hidden, irrelevant, duplicate = [row for _, row in evaluate(program, tests)]
    for result in (lowered, boosted, hidden, irrelevant, duplicate):
        assert result["title"] == "music essay", result
    assert lowered["alternatives"] and boosted["alternatives"]
    assert hidden["hidden"] == 1
    assert not any(result["alternatives"] for result in (hidden, irrelevant, duplicate))

    def silent(age, enabled=True, opened=False, responded=False, votes=None):
        seen = dict(site=SITE, query="astronomy", title="astronomy forecasts",
                    opened=opened, responded=responded, age=age)
        return request("music", ["forecasts", "events"], votes or [], passive=enabled, ignored=[seen])

    tests = [silent(DAY), silent(DAY - 1), silent(30 * DAY), silent(DAY, enabled=False),
             silent(DAY, opened=True), silent(DAY, responded=True),
             silent(DAY, votes=[vote("gardening", "forecasts", 1)])]
    unanswered, *rest = [row for _, row in evaluate(program, tests)]
    assert unanswered["title"] == "music events" and unanswered["alternatives"]
    assert all(result["title"] == "music forecasts" for result in rest)
    print("PASS  title controls, relevance, opt-out deduplication and weak delayed silence")


def behavior(program):
    # Hold the labels in the comparison context constant while changing
    # evidence mass. 'vs' is too short to trigger lexical term matching.
    def comparisons(count, age):
        history = [vote("rust", f"vs alternatives {n}", 1, age) for n in range(count)]
        return request("rust", ["vs peers"], history)

    rows = evaluate(program, [comparisons(2, 0), comparisons(16, 0), comparisons(16, 15 * DAY)])
    sparse, dense, aged = [result["ranking"]["explore"] for _, result in rows]
    assert 0 < dense < sparse <= 4 and dense < aged <= 4, (sparse, dense, aged)
    print(f"PASS  confidence bonus with 2 votes={sparse}, 16 votes={dense}, 16 aged 15 days={aged}")

    old = training("guide", "opinion", 1)
    changed = training("handbook", "editorial", -1) + training("guide", "opinion", 1, 120 * DAY)
    candidates = ["essay", "tutorial"]
    test = [
        request("photography", ["festival", "aperture"], []),
        request("астрономия", ["выставка", "телескоп"], []),
        request("music", candidates, old),
        request("music", candidates[::-1], changed),
        request("music", candidates, [], rankRatings=False, ratedTitles=[v["title"] for v in old]),
        request("music", candidates, old, rankRatings=False, ratedTitles=[]),
        request("music", candidates, []),
    ]
    first, second, before, after, off, stale, deleted = [row for _, row in evaluate(program, test)]
    for receipt, title in ((first, "photography aperture"), (second, "астрономия телескоп")):
        assert receipt["title"] == title and receipt["ranking"]["semantic"] > 0
        assert receipt["ranking"]["votes"] == 0
    assert before["title"] == "music tutorial" and after["title"] == "music essay", (before, after)
    assert before["ranking"]["pairwise"] > 0 and after["ranking"]["pairwise"] > 0
    assert off == stale == deleted and off["title"] == "music essay"
    assert not any(off["ranking"].values())
    print("PASS  EN/RU cold starts, recent reversal, rating opt-out and empty snapshot")


def previous_order(requests):
    # The input digest prevents stale recorded results after a fixture edit.
    # Record only source indices, never a second copy of the implementation.
    fixture = json.loads((ROOT / "tests/ranking_reference.json").read_text())
    payload = json.dumps(requests, sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(payload).hexdigest() == fixture["requests_sha256"]
    indices = fixture["order"].split()
    assert len(indices) == len(requests)
    results = []
    for query, order in zip(requests, indices):
        winner, *more = [query["web"][int(i)] for i in order]
        results.append(([], dict(title=winner["title"], alternatives=more)))
    print("Frozen full Radar selection at", fixture["source"][:12])
    return results


def adaptation(program):
    # Independent reviewers fixed the cases and labels before the fit changed.
    # Include the target strings and cohort names in the digest so labels cannot
    # move separately from their request. Git history is not required in CI.
    rows = []
    for suite in ("reversals", "novel"):
        make = runpy.run_path(str(ROOT / f"tests/ranking_{suite}.py"))["cases"]
        rows.extend(make(request, vote))
    fixture = json.loads((ROOT / "tests/ranking_adaptation.json").read_text())
    payload = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(payload).hexdigest() == fixture["cases_sha256"]
    assert len(rows) == len(fixture["first"]) == 260
    actual = evaluate(program, [query for _, _, query in rows])
    previous_full("adaptive", rows, actual)
    metrics = {}
    for (group, target, query), prior, (_, result) in zip(rows, fixture["first"], actual):
        titles = [item["title"] for item in query["web"]]
        visible = [result["title"]] + [item["title"] for item in result["alternatives"]]
        assert len(set(titles)) == 2 and target in titles and prior in ("0", "1")
        assert sorted(visible) == sorted(titles), (group, visible, titles)
        control = group == "balanced" or group.startswith("control ")
        if control:
            assert target == titles[0]
        before = titles[int(prior)] == target
        after = visible[0] == target
        for key in (group, "order controls" if control else "directional"):
            metrics.setdefault(key, []).append((before, after))
    print("Observable evidence, synthetic dependent replays vs", fixture["source"][:12])
    print("Source-order controls are reported separately from preference targets.")
    print("cohort                  n  old hits  new hits   wins  losses  unchanged")
    for group, outcomes in metrics.items():
        old, new = map(sum, zip(*outcomes))
        wins = outcomes.count((False, True))
        losses = outcomes.count((True, False))
        print(f"{group:21s}{len(outcomes):4d}{old:10d}{new:10d}{wins:7d}{losses:8d}{len(outcomes)-wins-losses:11d}")


def additional(program):
    suite = runpy.run_path(str(ROOT / "tests/ranking_contrasts.py"))

    def replay(source, requests):
        if source is None:
            return previous_order(requests)
        results = evaluate(source, requests)
        rows = suite["cases"](request, vote)
        assert [row[2] for row in rows] == requests
        previous_full("contrast", rows, results)
        return results

    return suite["run"](None, program, request, vote, replay)


if __name__ == "__main__":
    (ROOT / "build").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / "build") as directory:
        binary = compile_radar(directory)
        held_out(binary)
        behavior(binary)
        controls(binary)
        contextual(binary)
        close_calls(binary)
        additional(binary)
        adaptation(binary)
        for name in ("safety", "local", "ambiguity", "recency", "guardrails", "calibration",
                     "qualifiers", "interactions", "variants", "unseen"):
            check = runpy.run_path(str(ROOT / f"tests/ranking_{name}.py"))["run"]
            check(binary, request, vote, evaluate)

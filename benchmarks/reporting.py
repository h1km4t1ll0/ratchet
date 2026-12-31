"""Coverage, paired outcomes, meter completeness and cross-campaign changes."""

from collections import Counter
from decimal import Decimal
from statistics import median

import campaign
from protocol import AGENTS, PIN, TASKS, require
from scoring import GRADED


def summarize(rows, price):
    statuses = Counter(r["status"] for r in rows)
    metered = [r for r in rows if r.get("tokens") is not None]
    known = sum(r["tokens"] for r in metered)
    complete = len(metered) == len(rows)
    durations = [r["agent_seconds"] for r in rows if r.get("agent_seconds") is not None]
    return {
        "scheduled": len(rows), "graded": sum(statuses[s] for s in GRADED), "passed": statuses["passed"],
        "trace_confirmed_passes": sum(r["status"] == "passed" and r["trace_ok"] is True for r in rows),
        "status_counts": dict(statuses),
        "reported_calls": sum(r.get("calls", 0) for r in rows),
        "metered_turns": len(metered), "tokens_on_metered_turns": known if metered else None,
        "campaign_tokens": known if complete else None,
        "estimated_usd": str(Decimal(known) * price / 1_000_000) if complete and price is not None else None,
        "timed_scores": len(durations), "median_agent_seconds": median(durations) if durations else None,
        "turns_with_trace": sum(r.get("actions") is not None for r in rows),
        "observed_failed_tools": sum(r.get("failed_tools") or 0 for r in rows),
        "observed_recoveries": sum(r.get("recovered_tools") or 0 for r in rows),
    }


def report(root, price=None):
    meta = campaign.metadata(root)
    rows = list(campaign.rows(root, meta))
    sides = {agent: [r for r in rows if r["agent"] == agent] for agent in AGENTS}
    pairs = Counter()
    for left, right in zip(*sides.values()):
        if left["status"] not in GRADED or right["status"] not in GRADED:
            pairs["ungraded"] += 1
        elif left["status"] == "passed" and right["status"] == "passed":
            pairs["both"] += 1
        elif left["status"] == "passed":
            pairs["ratchet_only"] += 1
        elif right["status"] == "passed":
            pairs["reference_only"] += 1
        else:
            pairs["neither"] += 1
    return {
        "campaign": meta, "order_observed": meta["source"] == "live" and
            not any(r["status"] in ("missing", "interrupted", "invalid") for r in rows),
        "usd_per_million_tokens": str(price) if price is not None else None,
        "agents": {agent: summarize(group, price) for agent, group in sides.items()},
        "paired": {key: pairs[key] for key in ("both", "ratchet_only", "reference_only", "neither", "ungraded")},
        "turns": rows,
    }


def compare(before, after):
    left, right = report(before), report(after)
    for name in left["campaign"]:
        if name not in ("ratchet_revision", "engine_sha256"):
            require(left["campaign"][name] == right["campaign"][name], "Different campaign settings")
    groups = {agent: {key: [] for key in ("fixed", "regressed", "still_passed", "still_failed", "ungraded")}
              for agent in AGENTS}
    for previous, current in zip(left["turns"], right["turns"]):
        old, new = previous["status"], current["status"]
        if old not in GRADED or new not in GRADED:
            key = "ungraded"
        elif old == "passed":
            key = "still_passed" if new == "passed" else "regressed"
        else:
            key = "fixed" if new == "passed" else "still_failed"
        groups[current["agent"]][key].append(current["pair"])
    return {"before": left["campaign"], "after": right["campaign"], "pairs_by_agent": groups}


def markdown(data):
    campaign_meta = data["campaign"]
    labels = {"ratchet": "Ratchet", "reference": PIN["package"]}
    lines = ["# Matched file tasks", "",
             f"Source is {campaign_meta['source']}. Order verified from recorded times is {data['order_observed']}.",
             f"Ratchet revision `{campaign_meta['ratchet_revision']}` and {labels['reference']} revision `{PIN['revision']}`.",
             f"Plan `{campaign_meta['plan_sha256']}`, model {campaign_meta['model']['alias']}, "
             f"{campaign_meta['threads']} threads on `{campaign_meta['host']}`.", "",
             "| Agent | Passed / scheduled | Graded | Trace confirmed | Timeouts | Metered | Tokens | Estimated USD |",
             "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
    for agent, summary in data["agents"].items():
        fields = [labels[agent], f"{summary['passed']} / {summary['scheduled']}", summary["graded"],
                  summary["trace_confirmed_passes"], summary["status_counts"].get("timeout", 0),
                  summary["metered_turns"], summary["campaign_tokens"], summary["estimated_usd"]]
        lines.append("| " + " | ".join("unknown" if field is None else str(field) for field in fields) + " |")
    price = data["usd_per_million_tokens"]
    if price is not None:
        lines.extend(["", f"Cost uses the supplied flat rate of {price} USD per million reported tokens."])
    lines += ["", "A pair is ungraded when either side lacks a settled score with a valid snapshot.",
              "", "| Pair | Task | Input | Ratchet | " + labels["reference"] + " |", "| ---: | --- | --- | --- | --- |"]
    for number, task in enumerate(TASKS, 1):
        row = {r["agent"]: r["status"] for r in data["turns"] if r["pair"] == number}
        variant = "changed" if task["changed"] else "original"
        lines.append(f"| {number} | {task['case']} | {variant} | {row['ratchet']} | {row['reference']} |")
    return "\n".join(lines)

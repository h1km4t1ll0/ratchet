"""Freeze the shared, single-turn workspace inputs before any agent runs."""

import json
import sys
from hashlib import sha256

from cases import cases, workspace, writable


# All single-turn file tasks that run without the Rattle program runner.
TASKS = (
    "bulletin", "roster", "vacancies",
    "invoice", "incident", "returns",
    "handoff", "kiln", "inspection", "pickup", "sorting", "restock", "dispatch",
    "release", "maintenance",
)
AGENTS = ("ratchet", "reference")
PLAN_SHA256 = "1942ddb1e4abe27898ba6a38a841ccc38a638d4713c10ae7f91e56d0c78c7287"


def digest(value):
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return sha256(data.encode("utf-8")).hexdigest()


def plan():
    rows = []
    for changed in (False, True):
        for task in TASKS:
            files = workspace(task, changed)
            inputs = {path: sha256(content.encode("utf-8")).hexdigest() for path, content in files.items()}
            rows.append({
                "case": task, "changed": changed,
                "prompt": cases[task], "inputs_sha256": inputs,
                "access": "full" if writable(task) else "read",
                "order": list(AGENTS if len(rows) % 2 == 0 else reversed(AGENTS)),
            })
    if len(rows) != 30 or len({digest([r["prompt"], r["inputs_sha256"]]) for r in rows}) != 30:
        raise ValueError("Expected 30 distinct prompt and workspace pairs.")
    if digest(rows) != PLAN_SHA256:
        raise ValueError("The benchmark prompts, file bytes, access or run order changed.")
    return rows


def trial(agent, task, variant):
    if agent not in AGENTS or variant not in ("", "--changed"):
        raise ValueError("Invalid benchmark agent or variant.")
    changed = variant == "--changed"
    for index, row in enumerate(plan(), 1):
        if row["case"] == task and row["changed"] == changed:
            return dict(plan_sha256=PLAN_SHA256, pair=index, agent=agent, case=task, changed=changed,
                        order=row["order"].index(agent) + 1, call_limit=6, limit_seconds=600)
    raise ValueError("Task is outside the frozen comparison.")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        print(json.dumps({"plan_sha256": PLAN_SHA256, "tasks": plan()}, ensure_ascii=False, indent=2))
    elif len(sys.argv) == 4:
        try:
            row = trial(*sys.argv[1:])
        except ValueError as exc:
            print(exc, file=sys.stderr)
            raise SystemExit(2)
        print("TRIAL", json.dumps(row), file=sys.stderr)
    else:
        raise SystemExit("Expected an agent, one task and a variant.")

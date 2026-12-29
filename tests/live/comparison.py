"""Freeze the shared, single-turn workspace inputs before any agent runs."""

import json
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


if __name__ == "__main__":
    schedule = plan()
    print(json.dumps({"plan_sha256": digest(schedule), "tasks": schedule}, ensure_ascii=False, indent=2))

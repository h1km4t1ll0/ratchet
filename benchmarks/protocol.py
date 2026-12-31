"""Identity of the shared file tasks, the pinned drivers and one campaign."""

from hashlib import sha256
import json
import math
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
LIVE = ROOT / "tests" / "live"
sys.path.insert(0, str(LIVE))

import comparison

TASKS = comparison.plan()
AGENTS = comparison.AGENTS
PIN = json.loads((LIVE / "reference.json").read_text(encoding="utf-8"))
BUDGET = {"call_limit": 6, "completion_tokens": 512, "limit_seconds": 600}
MODEL = {
    "alias": "Qwen3.5-0.8B", "weights": "Q4_K_M",
    "weights_sha256": "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517",
    "server": "llama.cpp b13517", "context": 65536, "temperature": 0, "seed": 42,
    "reasoning": False, "parallel": 1,
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def encode(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def decode(raw):
    def unique(fields):
        value = dict(fields)
        require(len(fields) == len(value), "Duplicate JSON field")
        return value

    def finite(text):
        value = float(text)
        require(math.isfinite(value), "Nonfinite number")
        return value

    return json.loads(raw, object_pairs_hook=unique, parse_float=finite, parse_constant=finite)


def digest(data):
    return sha256(data).hexdigest()


def digests(files):
    return {name: digest(value.encode("utf-8")) for name, value in files.items()}


def identity():
    files = [LIVE / name for name in (
        "comparison.py", "cases.py", "recorder.py", "evidence.py", "run.sh", "matched.sh",
        "ratchet.sh", "ratchet.py", "ratchet_api.py", "reference_agent.py", "checkout.py",
        "after_timeout.py", "model.mjs", "usage.mjs", "listener.mjs", "bridge.py",
    )]
    files += [ROOT / "tests" / "launch-engine.sh"]
    drivers = {str(path.relative_to(ROOT)): digest(path.read_bytes()) for path in files}
    return {
        "schema": 1, "plan_sha256": comparison.PLAN_SHA256, "drivers_sha256": comparison.digest(drivers),
        "reference": PIN, "model": MODEL, "budget": BUDGET, "pairs": len(TASKS),
    }


def plan():
    return dict(identity(), tasks=TASKS)


def trial(pair, agent):
    require(type(pair) is int and 1 <= pair <= len(TASKS) and agent in AGENTS, "Unknown trial")
    row = TASKS[pair - 1]
    return {
        "plan_sha256": comparison.PLAN_SHA256, "pair": pair, "order": row["order"].index(agent) + 1,
        "case": row["case"], "changed": row["changed"], "agent": agent,
        "call_limit": BUDGET["call_limit"], "limit_seconds": BUDGET["limit_seconds"],
    }


def schedule():
    for pair, row in enumerate(TASKS, 1):
        for agent in row["order"]:
            yield trial(pair, agent)


def command(row):
    return ["sh", "tests/live/run.sh", row["agent"], "--matched",
            *(["--changed"] if row["changed"] else []), row["case"]]


def manifest(source, host, threads, revision, binary):
    require(source in ("live", "import"), "Unknown campaign source")
    require(isinstance(host, str) and re.fullmatch(r"[a-zA-Z0-9._-]{1,64}", host), "Use a short public host label")
    require(type(threads) is int and 1 <= threads <= 1024, "Invalid thread count")
    for value, n in ((revision, 40), (binary, 64)):
        require(isinstance(value, str) and len(value) == n and re.fullmatch("[a-f0-9]+", value),
                "Provide the recorded Ratchet revision and engine SHA-256")
    return dict(identity(), source=source, host=host, threads=threads, ratchet_revision=revision, engine_sha256=binary)

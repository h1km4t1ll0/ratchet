"""Compare a complete local Ratchet run to the published file and count outcomes."""

from collections import Counter
import json
import math
from pathlib import Path
import sys


def baseline():
    docs = Path(__file__).resolve().parents[2] / "docs"
    counts = json.loads((docs / "line-count-runs.json").read_text(encoding="utf-8"))
    archive = json.loads((docs / "agent-split-runs.json").read_text(encoding="utf-8"))
    if counts["regression"]["base"] != "agent-split-runs.json" or counts["model_sha256"] != archive["model_sha256"]:
        raise ValueError("Incompatible archives")
    prior = {(t["case"], t["changed"]): t for t in archive["tasks"]}
    expected = {}
    for delta in counts["regression"]["deltas"]:
        key = delta["case"], delta["changed"]
        row = {**prior.pop(key), **delta}
        row["snapshot"] = {name: row.pop(name) for name in ("inputs_sha256", "files_sha256", "changes")}
        expected[key] = row
    if prior:
        raise ValueError("Incomplete file archive")
    for attempt in counts["ratchet"]["attempts"]:
        row = attempt["result"]
        expected[row["case"], row["changed"]] = row
    if not expected or any(not row["ok"] or not row["answered"] or not row["trace_ok"] for row in expected.values()):
        raise ValueError("The reference set must contain successful turns")
    return expected


def unique(fields):
    result = dict(fields)
    if len(result) != len(fields):
        raise ValueError("Duplicate field")
    return result


def same(left, right):
    # JSON booleans and numbers compare equal under ordinary Python equality.
    return json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True)


def compare(lines, expected):
    """Reject repetitions and keep interrupted turns and timeouts ungraded."""
    reports = []
    pending = None
    seen = set()
    requested = False
    for line in lines:
        tag, _, payload = line.rstrip().partition(" ")
        if tag == "BEGIN":
            if pending is not None:
                reports.append((pending, "incomplete"))
            fields = payload.split()
            if len(fields) not in (2, 3) or fields[0] != "ratchet" or fields[2:] not in ([], ["--changed"]):
                raise ValueError("Expected a Ratchet turn")
            pending = fields[1], len(fields) == 3
            if pending not in expected or pending in seen:
                raise ValueError("Unknown or duplicate turn")
            seen.add(pending)
            requested = False
        elif tag == "MODEL":
            meta = json.loads(payload, object_pairs_hook=unique)
            if pending is None or not isinstance(meta, dict) or set(meta) != {"bytes", "tools"}:
                raise ValueError("Unexpected model request")
            if any(type(n) is not int for n in meta.values()) or meta["bytes"] <= 0 or meta["tools"] < 0:
                raise ValueError("Invalid model request")
            requested = True
        elif tag in ("SCORE", "TIMEOUT"):
            if pending is None:
                raise ValueError("Result has no matching turn")
            row = json.loads(payload, object_pairs_hook=unique)
            if not isinstance(row, dict) or row.get("case") != pending[0]:
                raise ValueError("Mismatched task")
            if tag == "TIMEOUT":
                if "changed" in row and row["changed"] is not pending[1]:
                    raise ValueError("Mismatched timeout variant")
                reports.append((pending, "timeout"))
            else:
                if not requested:
                    raise ValueError("No model request for score")
                if row.get("changed") is not pending[1]:
                    raise ValueError("Mismatched input variant")
                duration = row.get("seconds")
                if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
                    raise ValueError("Invalid elapsed time")
                original = expected[pending]
                differences = [name for name in original if name != "seconds"
                               and (name not in row or not same(row[name], original[name]))]
                if row.keys() - original.keys():
                    differences.append("extra fields")
                reports.append((pending, "changed " + ", ".join(differences) if differences else "match"))
            pending = None
        elif tag:
            raise ValueError("Unexpected record in benchmark output")
    if pending is not None:
        reports.append((pending, "incomplete"))
    reports.extend((key, "missing") for key in expected if key not in seen)
    return reports


def main():
    try:
        reports = compare(sys.stdin, baseline())
    except (ValueError, OverflowError, RecursionError):
        print("Invalid run. Check the input, variant markers and duplicate records.", file=sys.stderr)
        return 2
    for (name, changed), status in reports:
        print(name, "alternate" if changed else "original", status)
    counts = Counter(status.split()[0] for _, status in reports)
    print(" ".join(f"{key}={counts[key]}" for key in ("match", "changed", "timeout", "incomplete", "missing")))
    return int(counts["match"] != len(reports))


if __name__ == "__main__":
    sys.exit(main())

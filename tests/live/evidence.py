"""Small, redacted projections of each harness's own tool records."""

import json

from cases import outputs, workspace


def _entry(tool, path, success, allowed):
    if isinstance(path, str):
        path = path.removeprefix("./")
    # Keep neither arbitrary model arguments nor workspace contents.
    return {
        "tool": tool if isinstance(tool, str) and tool.isidentifier() and len(tool) <= 64 else "unknown",
        "path": path if isinstance(path, str) and path in allowed else None,
        "success": success,
    }


def final_answer(completed, text):
    """Distinguish a regular answer from Ratchet's final-turn fallback."""
    return completed is True and isinstance(text, str) and bool(text.strip()) and not text.strip().startswith(
        "Hex stopped without a final answer."
    )


def export_receipt(case, messages):
    """Only a separate engine event directly after matching readback counts."""
    if case not in ("dispatch", "restock", "sorting", "pickup"):
        return None
    positions = [i for i, row in enumerate(messages) if row.get("role") == "export_receipt"]
    if len(positions) != 1 or positions[0] < 2:
        return None
    i = positions[0]
    action, observation, event = messages[i-2:i+1]
    if action.get("role") != "action" or observation.get("role") != "observation":
        return None
    if any(m.get("role") in ("action", "user") for m in messages[i+1:]):
        return None
    try:
        read = json.loads(action["content"])
        receipt = json.loads(event["content"])
        text = observation["content"]
        if (isinstance(read, dict) and read.get("tool") == "read" and read.get("path") in outputs(case)
                and isinstance(text, str) and text and not text.startswith("error: ")
                and receipt == {"path": read["path"], "bytes": len(text.encode())}
                and type(receipt["bytes"]) is int and supported(case, ratchet_trace(case, messages[:i]))):
            return receipt
    except (KeyError, ValueError, TypeError):
        pass
    return None


def ratchet_trace(case, messages):
    allowed = set(workspace(case)) | outputs(case)
    trace = []
    for index, message in enumerate(messages):
        if message.get("role") != "action":
            continue
        action = json.loads(message["content"])
        reply = messages[index + 1] if index + 1 < len(messages) else {}
        success = None
        if reply.get("role") == "observation" and isinstance(reply.get("content"), str):
            # The live fixtures do not start with the agent's error marker.
            success = not reply["content"].startswith("error: ")
        trace.append(_entry(action.get("tool"), action.get("path"), success, allowed))
    return trace


def ouro_trace(case, log):
    """Only settlement rows count. Starts, timeouts and model text are not results."""
    if not log.is_file():
        return None
    allowed = set(workspace(case)) | outputs(case)
    trace = []
    seen = set()
    with log.open(encoding="utf-8") as records:
        for line in records:
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                return None
            if row.get("type") != "tool_call" or row.get("task_id") != "bench1":
                continue
            identity = row.get("invocation_id")
            if identity and identity in seen:
                continue
            if identity:
                seen.add(identity)
            args = row.get("args")
            if not isinstance(args, dict) or args.get("root") not in (None, "", "active_workspace"):
                return None
            path = args.get("path")
            if args.get("files"):
                return None
            error = row.get("is_error")
            success = not error if isinstance(error, bool) else None
            trace.append(_entry(row.get("tool"), path, success, allowed))
    return trace


def supported(case, trace):
    """Check observable steps separately from the answer and filesystem grade."""
    if trace is None or any(e["success"] is None for e in trace):
        return None
    if any(e["success"] and e["tool"] in {"run_command", "edit_batch", "apply_patch"} for e in trace):
        # A shell command or a batch can touch many paths. Do not infer effects.
        return None
    reads = {"read", "read_file"}
    searches = {"search", "search_code"}
    writes = {"write", "write_file", "edit", "edit_text"}
    events = [(e["tool"], e["path"]) for e in trace if e["success"] is True]

    def found(tools, path):
        return any(tool in tools and name == path for tool, name in events)

    if case == "invoice":
        return found(reads | {"sum_csv"}, "orders.csv")
    if case == "incident":
        return found(reads | searches, "service.log")
    if case == "returns":
        return found(reads, "policy.txt") and found(reads | {"select_csv"}, "returns.txt")
    if case in ("dispatch", "restock", "sorting", "pickup"):
        policy, table, target = {
            "dispatch": ("paging.txt", "alerts.csv", "page.txt"),
            "restock": ("replenishment.md", "inventory.csv", "order.txt"),
            "pickup": ("window.txt", "arrivals.csv", "pickup.txt"),
            "sorting": ("sorting.md", "parcels.csv", "belt.txt"),
        }[case]
        saves = [i for i, (tool, path) in enumerate(events) if path == target and tool in writes]
        if not saves:
            return False
        before = events[:saves[0]]
        after = events[saves[-1] + 1:]
        return (
            any(t in reads and p == policy for t, p in before)
            and any(t in reads | {"select_csv"} and p == table for t, p in before)
            and any(t in reads and p == target for t, p in after)
        )
    if case == "handoff":
        return any(
            tool in writes and path == "contact.txt" and
            any(t in reads and p == "handoff.txt" for t, p in events[:i])
            for i, (tool, path) in enumerate(events)
        )
    if case in ("maintenance", "release"):
        target = "package.json" if case == "release" else "service.ini"
        if case == "maintenance":
            writes.add("set_ini")
        steps = [tool for tool, path in events if path == target]
        edits = [i for i, tool in enumerate(steps) if tool in writes]
        return bool(edits) and any(t in reads for t in steps[:edits[0]]) and any(
            t in reads for t in steps[edits[-1] + 1:]
        )
    raise ValueError(f"Unknown task: {case}")

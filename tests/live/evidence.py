"""Small, redacted projections of each harness's own tool records."""

import json

from cases import workspace


def _entry(tool, path, success, allowed):
    if isinstance(path, str):
        path = path.removeprefix("./")
    # Keep neither arbitrary model arguments nor workspace contents.
    return {
        "tool": tool if isinstance(tool, str) and tool.isidentifier() and len(tool) <= 64 else "unknown",
        "path": path if isinstance(path, str) and path in allowed else None,
        "success": success,
    }


def ratchet_trace(case, messages):
    allowed = set(workspace(case)) | {"contact.txt"}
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
    allowed = set(workspace(case)) | {"contact.txt"}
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
    if case == "handoff":
        return any(
            tool in writes and path == "contact.txt" and
            any(t in reads and p == "handoff.txt" for t, p in events[:i])
            for i, (tool, path) in enumerate(events)
        )
    if case in ("maintenance", "release"):
        target = "package.json" if case == "release" else "service.ini"
        steps = [tool for tool, path in events if path == target]
        edits = [i for i, tool in enumerate(steps) if tool in writes]
        return bool(edits) and any(t in reads for t in steps[:edits[0]]) and any(
            t in reads for t in steps[edits[-1] + 1:]
        )
    raise ValueError(f"Unknown task: {case}")

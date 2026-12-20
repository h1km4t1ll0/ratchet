"""One direct turn of the reference agent in the disposable container from run.sh."""

import json
import os
import sys
import threading
import time

from bridge import serve
from cases import cases, exact_reply, seed
from recorder import assess
from evidence import reference_trace, supported
from ouroboros import config
from ouroboros.agent import make_agent
from supervisor import state

phase = os.environ.get("PAIRED_TURN")
if not phase:
    threading.Thread(target=serve, args=("127.0.0.1",), daemon=True).start()
repeat = phase == "offline"
task_id = "bench2" if repeat else "bench1"
model = "openai-compatible::Qwen3.5-0.8B"
settings = {
    "OPENAI_COMPATIBLE_BASE_URL": "http://127.0.0.1:19874/v1",
    "OPENAI_COMPATIBLE_API_KEY": "local",
    "OUROBOROS_MODEL": model,
    "OUROBOROS_MAIN_CHAT_MODEL": model,
    "OUROBOROS_MODEL_LIGHT": model,
    "OUROBOROS_MODEL_HEAVY": model,
    "OUROBOROS_MODEL_FALLBACKS": "",
    "OUROBOROS_MAX_ROUNDS": "6",
    "OUROBOROS_CONTEXT_MODE": "nano",
    "OUROBOROS_RUNTIME_MODE": "light",
    "OUROBOROS_CONTEXT_MODE_AUTO_LOW": "false",
    "OUROBOROS_MODEL_CONTEXT_WINDOWS": json.dumps({"main": 65536, "light": 65536}),
    "OUROBOROS_UI_LANGUAGE": "en",
}
config.SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
if not repeat:
    with config.SETTINGS_PATH.open("x") as out:
        json.dump(settings, out)
elif not config.SETTINGS_PATH.is_file():
    raise ValueError("The first agent settings did not survive")
config.apply_settings_to_env(config.load_settings())
state.init(config.DATA_DIR, total_budget_limit=200)
state.init_state()
agent = make_agent(str(config.REPO_DIR), str(config.DATA_DIR))
case = sys.argv[1]
changed = sys.argv[2:] == ["--changed"]
# A folderless turn's active workspace is its own task drive.
root = config.DATA_DIR / "task_drives" / task_id
if not repeat:
    seed(root, changed, case)
elif not changed or not assess(case, "", root, changed)["ok"]:
    raise ValueError("Expected the updated task drive")
task = {
    "id": task_id,
    "type": "task",
    "chat_id": 1,
    "text": cases[case],
    "_is_direct_chat": True,
    "metadata": {"resource_intent": {"kind": "explicit_none"}},
}
started = time.monotonic()
events = agent.handle_task(task)
elapsed = round(time.monotonic() - started, 3)
messages = [e["text"] for e in events if e["type"] == "send_message"]
usage = next((e for e in events if e["type"] == "task_metrics"), {})
answer = (messages or [""])[-1]
trace = reference_trace(case, config.DATA_DIR / "logs" / "tools.jsonl", task_id)
print(
    "SCORE",
    json.dumps(
        {
            "case": case,
            "changed": changed,
            **assess(case, answer, root, changed),
            "text": answer,
            "actions": usage.get("tool_call_counts"),
            "trace": trace,
            "trace_ok": supported(case, trace),
            "exact_reply_ok": exact_reply(case, answer, changed),
            "reason": usage.get("reason_code"),
            **({"chat": task["chat_id"], "task": task_id, "process": os.getpid()} if phase else {}),
            "seconds": elapsed if phase else usage.get("duration_sec"),
        }
    ),
    flush=True,
)

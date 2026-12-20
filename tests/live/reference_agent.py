"""One direct turn of the reference agent in the disposable container from run.sh."""

import json
import sys
import threading

from bridge import serve
from cases import cases, exact_reply, seed
from recorder import assess
from evidence import reference_trace, supported
from ouroboros import config
from ouroboros.agent import make_agent
from supervisor import state

threading.Thread(target=serve, args=("127.0.0.1",), daemon=True).start()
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
with config.SETTINGS_PATH.open("x") as out:
    json.dump(settings, out)
config.apply_settings_to_env(config.load_settings())
state.init(config.DATA_DIR, total_budget_limit=200)
state.init_state()
agent = make_agent(str(config.REPO_DIR), str(config.DATA_DIR))
case = sys.argv[1]
changed = sys.argv[2:] == ["--changed"]
# A folderless turn's active workspace is its own task drive.
root = config.DATA_DIR / "task_drives" / "bench1"
seed(root, changed, case)
task = {
    "id": "bench1",
    "type": "task",
    "chat_id": 1,
    "text": cases[case],
    "_is_direct_chat": True,
    "metadata": {"resource_intent": {"kind": "explicit_none"}},
}
events = agent.handle_task(task)
messages = [e["text"] for e in events if e["type"] == "send_message"]
usage = next((e for e in events if e["type"] == "task_metrics"), {})
answer = (messages or [""])[-1]
trace = reference_trace(case, config.DATA_DIR / "logs" / "tools.jsonl")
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
            "seconds": usage.get("duration_sec"),
        }
    ),
    flush=True,
)

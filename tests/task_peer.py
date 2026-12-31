"""Disposable database and model peer shared by isolated engine tests."""

import hashlib
import json
import re
from http.server import BaseHTTPRequestHandler
from queue import Empty


ADMIN, OTHER, OPERATOR, VIEWER = (letter * 64 for letter in "abcd")
ACCOUNTS = {
    ADMIN: ("default", "admin"), OTHER: ("other", "admin"),
    OPERATOR: ("default", "operator"), VIEWER: ("default", "viewer"),
}
SETTINGS = dict(provider="local", model="fixture", toolProtocol="native", token="",
                tools="list,read,write,edit,move,mkdir,plugin,remember,propose", steps="2")


def single_phase_finish(old, new, header, answer):
    """Mirror the private mission exception in ratchet_private.task_publish."""
    excluded = {"partner", "held", "staged", "autoResume", "resumeOwner", "resumeConfig",
                "inspect", "inspectConfig", "reviewPath", "reviewPage", "reviewEvidence",
                "intervalMinutes", "nextPhaseAt", "outline", "dependencies", "evidence"}
    if excluded.intersection(old) or old["id"] != "mission" or old["checkpoint"] != "" or old["attempt"] != "":
        return False
    if (not re.fullmatch("[0-9a-f]{64}", old["missionSource"])
            or not re.fullmatch("[0-9a-f]{32}", old["reviewKey"])
            or not isinstance(old["reviewNote"], str) or not old["reviewNote"].strip()
            or not isinstance(old["reviewDraft"], str) or not old["reviewDraft"].strip()):
        return False
    for key in ("phases", "completed", "parallelism", "callLimit", "repairs", "active"):
        if type(old[key]) is not int:
            return False
    if (old["phases"], old["completed"], old["parallelism"], old["callLimit"]) != (1, 0, 1, 4):
        return False
    local = "missionRepair" in old
    if local and (type(old["missionRepair"]) is not int or old["missionRepair"] != 1 or old["repairs"] != 1):
        return False
    if old["repairs"] not in (0, 1):
        return False
    drafts = 1 + old["repairs"]
    calls = [0, 0, 0, drafts, drafts - int(local)]
    if old["workerCalls"] != calls or any(type(n) is not int for n in old["workerCalls"]):
        return False
    usage = {key: old[key] for key in ("callsUsed", "meteredCalls", "reportedTokens")}
    if (old["phaseUsage"] != [usage] or old["callsUsed"] != sum(calls)
            or any(type(n) is not int for row in (usage, old["phaseUsage"][0]) for n in row.values())
            or not 0 <= old["meteredCalls"] <= sum(calls)
            or not 0 <= old["reportedTokens"] <= old["meteredCalls"] * (2**32 - 1)):
        return False
    if (header["content"] != "Phase 1 of 1" or new["revision"] in (old["reviewKey"], old["runId"])
            or answer["attempt"] in (old["reviewKey"], old["runId"], old["revision"], new["revision"])):
        return False
    checkpoint = old["reviewDraft"].lstrip()[:1024]
    expected = dict(old, status="completed", completed=1, revision=new["revision"], updated=new["updated"],
                    checkpoint=checkpoint, dependencies=[[]], evidence=[checkpoint])
    del expected["reviewDraft"]
    return expected == new


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, obj, code=200, pause=None):
        body = json.dumps(obj).encode()
        try:
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if pause is not None:
                started, release = pause
                split = len(body) // 2
                self.wfile.write(body[:split])
                self.wfile.flush()
                started.set()
                if not release.wait(12):
                    return
                body = body[split:]
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # A stopped worker or killed engine may have disconnected.

    def task_write(self, rows, data):
        with self.server.task_lock:
            value = data["v"]
            current = json.loads(rows.get("task", "{}"))
            expected = current.get("revision", current.get("runId", ""))
            if data["k"] != expected:
                return "stale"
            if value:
                revision = json.loads(value).get("revision")
                if not isinstance(revision, str) or not revision or revision == expected:
                    return "stale"
                rows["task"] = value
            else:
                rows.pop("task", None)
            return "saved"

    def task_publish(self, rows, data):
        """Check the staged phase and commit its checkpoint and transcript together."""
        return self.commit_report(rows, data, final=False)

    def task_finish(self, rows, data):
        """Only the approved private draft may become the final chat answer."""
        return self.commit_report(rows, data, final=True)

    def commit_report(self, rows, data, final):
        with self.server.task_lock:
            try:
                old = json.loads(rows["task"])
                if data["k"] != old["revision"]:
                    return "stale"
                record, transcript = data["v"].split("\n", 1)
                if not transcript.endswith("\n"):
                    return "stale"
                new = json.loads(record)
                header, *trace, answer = [json.loads(line) for line in transcript[:-1].split("\n")]
                run = old["runId"]
                phase = old["completed"] + 1
                if old["status"] != "running" or old["active"] != 0 or new["active"] != 0:
                    return "stale"
                if not new["revision"] or new["revision"] == old["revision"] or new["completed"] != phase:
                    return "stale"
                if "held" in new or "staged" in new:
                    return "stale"
                if old["phases"] == 1 and (not final or not single_phase_finish(old, new, header, answer)):
                    return "stale"
                if final:
                    report = old["reviewDraft"]
                    if phase != old["phases"] or new["status"] != "completed" or trace or "reviewDraft" in new:
                        return "stale"
                    if not report or any(task["reviewState"] != "approved" for task in (old, new)):
                        return "stale"
                    if new["repairs"] != old["repairs"] or new.get("reviewNote") != old.get("reviewNote"):
                        return "stale"
                else:
                    held = old["held"]
                    report = held["report"]
                    if old["staged"] != phase or held["phase"] != phase or held["run"] != run:
                        return "stale"
                    if new["status"] != "running" or trace != held["trace"]:
                        return "stale"
                if any(new[key] != old[key] for key in ("runId", "id", "phases", "callLimit", "callsUsed",
                                                       "meteredCalls", "reportedTokens")):
                    return "stale"
                if new.get("phaseUsage") != old.get("phaseUsage"):
                    return "stale"
                if (header["role"], header["taskRun"], header["phase"], header["phases"]) != (
                        "user", run, phase, old["phases"]):
                    return "stale"
                if (answer["role"], answer["taskReport"], answer["base"], answer["content"]) != (
                        "assistant", run, old["completed"], report):
                    return "stale"
                if not re.fullmatch("[0-9a-f]{32}", answer["attempt"]):
                    return "stale"
                session = "sessions/" + old["id"]
            except (KeyError, ValueError, TypeError):
                return "stale"
            rows.update({"task": record, session: rows.get(session, "") + transcript})
            return "saved"

    def model_reply(self, request):
        return self.server.answers.get_nowait()

    def tenants(self):
        return "default\nother"

    def read_record(self, rows, data):
        return rows.get(data["k"], "")

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/model":
            self.server.requests.append(data)
            try:
                reply, started, release, partial, finished = self.model_reply(data)
            except Empty:
                return self.respond({}, 503)
            try:
                if not partial:
                    started.set()
                    if not release.wait(12) or reply is None:
                        return self.respond({}, 503)
                choice = dict(message=dict(content=reply)) if isinstance(reply, str) else reply
                pause = (started, release) if partial else None
                return self.respond(dict(choices=[choice]), pause=pause)
            finally:
                if finished is not None:
                    finished.set()

        op, key, value = data["op"], data["k"], data["v"]
        rows = self.server.records.setdefault(data["ns"], {})
        result = ""
        if op == "auth":
            identity = ACCOUNTS.get(key)
            result = json.dumps(dict(tenant=identity[0], role=identity[1]) if identity else {})
        elif op == "get":
            result = self.read_record(rows, data)
        elif op == "task-write":
            result = self.task_write(rows, data)
        elif op == "task-route":
            result = hashlib.sha256(value.encode("utf-8")).hexdigest()
        elif op == "task-publish":
            result = self.task_publish(rows, data)
        elif op == "task-finish":
            result = self.task_finish(rows, data)
        elif key == "task" and op in ("put", "append", "delete"):
            self.server.unexpected.append(op)
            return self.respond({}, 400)
        elif op == "put":
            rows[key] = value
        elif op == "append":
            rows[key] = rows.get(key, "") + value
            if data["ns"] == "test" and key == "sessions/notes" and self.server.pause_report:
                expected, saved, release = self.server.pause_report
                row = json.loads(value)
                if row["role"] == "assistant" and row["content"] == expected:
                    self.server.pause_report = None
                    saved.set()
                    if not release.wait(12):
                        return self.respond({}, 503)
        elif op == "delete":
            rows.pop(key, None)
        elif op == "delete-chat":
            for prefix in ("titles/", "sessions/"):
                rows.pop(prefix + key, None)
        elif op == "list":
            result = "\n".join(k[len(key):] for k in rows.copy() if k.startswith(key))
        elif op == "load-settings":
            result = json.dumps(getattr(self.server, "settings", SETTINGS))
        elif op == "memory-state":
            result = json.dumps(dict(text="", revision="new"))
        elif op == "session-list":
            result = "[]"
        elif op == "run-guards":
            result = "{}"
        elif op == "health":
            result = "fixture"
        elif op == "tenants":
            result = self.tenants()
        elif data == dict(op="radar-due", ns="test", k="", v=""):
            # This installation has no personal watches. Keep rejecting
            # tenant-scoped scans, unexpected arguments and private writes.
            result = "[]"
        elif (data == dict(op="agenda-worker", ns="test", k="claim", v=value)
              and isinstance(value, str) and re.fullmatch(r'\{"key":"[a-zA-Z0-9_-]{32,128}"\}', value)):
            # Keyed Codex fixtures also start the private agenda worker.
            # They have no pending jobs and cannot submit worker receipts.
            result = "{}"
        else:
            self.server.unexpected.append(op)
            return self.respond({}, 400)
        self.respond(dict(value=result))

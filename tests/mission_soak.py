"""Restart the real engine across timed observations in a private PostgreSQL installation."""

import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def now():
    return time.time_ns() // 1_000_000


def engine_digest():
    with Path("/engine").open("rb") as binary:
        return hashlib.file_digest(binary, "sha256").hexdigest()


class Fixture(BaseHTTPRequestHandler):
    """Only the model is scripted. Record every request, including unexpected retries."""

    def log_message(self, *_):
        pass

    def answer(self, index, messages):
        return self.server.answers[index]

    def do_POST(self):
        index = len(self.server.arrivals)
        self.server.arrivals.append(now())
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path != "/model" or data.get("model") != "fixture" or index >= len(self.server.answers):
            self.send_error(400)
            return
        self.server.prompts.append(json.dumps(data["messages"]))
        answer = self.answer(index, data["messages"])
        body = json.dumps(dict(choices=[dict(message=dict(role="assistant", content=answer))],
                               usage=dict(total_tokens=17))).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def post(host, path, body, cookie=""):
    conn = HTTPConnection(host, timeout=5)
    try:
        conn.request("POST", path, json.dumps(body),
                     {"Content-Type": "application/json", "X-Ratchet": "1", "Cookie": cookie})
        response = conn.getresponse()
        data = response.read()
        require(response.status == 200, f"{body['op']} returned HTTP {response.status}")
        return json.loads(data), response.getheader("Set-Cookie", "").split(";", 1)[0]
    finally:
        conn.close()


class Soak:
    def __init__(self, phases, minutes, peer):
        self.phases = phases
        self.minutes = minutes
        self.peer = peer
        self.engine = None
        self.restarts = 0
        self.db_url = os.environ["RATCHET_DB_URL"]
        self.digest = engine_digest()
        self.password = secrets.token_hex(24)
        self.cookie = ""
        self.reports = [f"Sample {i} recorded." for i in range(1, phases)] + ["All samples accounted for."]
        peer.answers = self.reports + ["PASS\nThe summary covers all samples."]
        peer.arrivals, peer.prompts = [], []

    def api(self, op, **args):
        result, cookie = post("127.0.0.1:7000", "/api", dict(op=op, **args), self.cookie)
        if cookie:
            self.cookie = cookie
        return result["data"]

    def checkpoint(self):
        record, _ = post("dbapi:3000", "/rpc/ratchet",
                         dict(op="get", ns=os.environ["RATCHET_NAMESPACE"], k="task", v=""))
        task = json.loads(record["value"])
        require(task["runId"] == self.run_id and task["autoResume"] == 1, "Mission identity changed")
        require(task["status"] in ("running", "completed"), f"Unexpected state {task['status']}")
        return task

    def kill(self):
        if self.engine is not None:
            self.engine.kill()
            self.engine.wait(timeout=5)
            self.engine = None

    def launch(self, first=False):
        require(engine_digest() == self.digest, "Engine changed before restart")
        url = f"http://127.0.0.1:{self.peer.server_port}/model"
        env = dict(os.environ, RATCHET_URL=url, RATCHET_DB_URL=self.db_url)
        self.engine = subprocess.Popen(["/engine", "serve"], env=env,
                                       stdout=subprocess.DEVNULL)
        end = time.monotonic() + 25
        while True:
            require(self.engine.poll() is None, "Engine exited during startup")
            try:
                status = self.api("me")
                break
            except (OSError, RuntimeError):
                require(time.monotonic() < end, "Engine or database did not start")
                time.sleep(0.25)
        if first:
            require(status.get("setup") is True, "Expected a new installation")
            self.api("bootstrap", username="tester", password=self.password)
        else:
            self.restarts += 1
            if not status.get("authenticated"):
                self.api("login", username="tester", password=self.password)

    def wait_for(self, label, predicate, timeout=20):
        end = time.monotonic() + timeout
        while True:
            require(self.engine.poll() is None, "Unexpected engine exit")
            result = predicate()
            if result:
                return result
            require(time.monotonic() < end, "Timed out waiting for " + label)
            time.sleep(0.2)

    def verify_progress(self, record, completed, calls):
        # A pair may already have spent three calls after one published
        # phase. Only the final phase also runs an independent review.
        used = [int(phase <= calls) for phase in range(1, self.phases + 1)]
        if calls == self.phases + 1:
            used[-1] += 1
        usage = [dict(callsUsed=n, meteredCalls=n, reportedTokens=n * 17) for n in used]
        expected = dict(completed=completed, callsUsed=calls, callLimit=self.phases + 1,
                        meteredCalls=calls, reportedTokens=calls * 17, phaseUsage=usage, evidence=self.reports[:completed])
        for key, value in expected.items():
            require(record.get(key) == value, f"Unexpected {key} after phase {completed}")
        require(len(self.peer.arrivals) == calls, "Unexpected provider call count")

    def restart_at(self, phase):
        self.wait_for("the next checkpoint", lambda: self.checkpoint()["completed"] == phase)
        before = self.checkpoint()
        self.verify_progress(before, phase, phase)
        interval = self.minutes * 60_000
        require(self.peer.arrivals[phase - 1] <= before["lastReportAt"] <= now(), "Misdated report")
        due = before["lastReportAt"] + interval
        require(before["nextPhaseAt"] == due > now(), "Invalid observation deadline")
        self.kill()
        # Simulate contention at boot, then let an early request show up before the deadline.
        with Path(".ratchet/default-lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.launch()
            self.wait_for("a fresh owner", lambda: self.checkpoint()["resumeOwner"] != before["resumeOwner"])
            claimed = self.checkpoint()
            require(claimed["revision"] != before["revision"], "The claim reused a revision")
            require(claimed["nextPhaseAt"] == due, "Restart shifted the timer")
            require(self.api("taskStatus").get("waitingForPhase") == 1, "Timer was lost during restart")
            self.verify_progress(claimed, phase, phase)
            print(f"Restart {phase} · saved {phase}/{self.phases} · calls {phase}/{self.phases + 1} · due {due} ms UTC")
            fcntl.flock(lock, fcntl.LOCK_UN)
            # Leave room for a checkpoint read and a session check on busy runners.
            relock_at = due - 12_000
            while now() < relock_at:
                time.sleep(min(30, max(0, relock_at - now()) / 1000))
                require(self.engine.poll() is None, "Worker exited during an observation gap")
                require(self.checkpoint() == claimed, "Checkpoint changed while waiting")
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # A 24-hour observation can outlast the browser session.
            if not self.api("me").get("authenticated"):
                self.api("login", username="tester", password=self.password)
            require(now() < due, "Missed the end of the observation gap")
            while now() < due:
                task = self.api("taskStatus")
                if now() < due:
                    require(task.get("waitingForPhase") == 1 and not task.get("waitingForWorkspace"),
                            "Workspace wait started before the deadline")
                time.sleep(0.2)
            self.wait_for("workspace contention", lambda: self.api("taskStatus").get("waitingForWorkspace"))
            require(self.checkpoint() == claimed, "The workspace wait spent an attempt")
            require(len(self.peer.arrivals) == phase, "A request ran before the workspace was free")
        self.wait_for("the next request", lambda: len(self.peer.arrivals) > phase)
        require(self.peer.arrivals[phase] >= due, "Observation ran early")
        require(self.peer.arrivals[phase] - self.peer.arrivals[phase - 1] >= interval, "Short sample interval")

    def run(self):
        started = time.monotonic()
        self.launch(first=True)
        self.api("config", provider="local", model="fixture", toolProtocol="native", token="",
                 tools="read", steps="2")
        start = self.api("taskStart", id="soak", prompt="Report each sample, then summarize them.",
                         phases=self.phases, intervalMinutes=self.minutes, callLimit=self.phases + 1,
                         review=1, autoResume=1)
        self.run_id = start["runId"]
        for phase in range(1, self.phases - 1):
            self.restart_at(phase)
        self.wait_for("final approval", lambda: self.checkpoint()["status"] == "completed")
        done = self.checkpoint()
        self.verify_progress(done, self.phases, self.phases + 1)
        require(done["reviewState"] == "approved" and "nextPhaseAt" not in done, "Final review incomplete")
        require(all(report in self.peer.prompts[-2] for report in self.reports[:-1]), "Missing synthesis inputs")
        messages = self.api("messages", id="soak")
        require([m["content"] for m in messages if m["role"] == "assistant"] == self.reports,
                "Missing, duplicated or out-of-order replies")
        require(engine_digest() == self.digest, "Engine changed during the test")
        print(json.dumps(dict(engine=self.digest,
                              seconds=round(time.monotonic() - started, 1), phases=self.phases,
                              intervalMinutes=self.minutes, restarts=self.restarts,
                              requests=len(self.peer.arrivals), review=done["reviewState"])))


def main(scenario, handler=Fixture):
    phases, minutes = map(int, sys.argv[1:])
    require(3 <= phases <= 12 and 1 <= minutes <= 1440, "Invalid phase count or observation gap")
    require(re.fullmatch("soak_[a-f0-9]{24}", os.getenv("RATCHET_NAMESPACE", ""))
            and os.getenv("RATCHET_DB_URL") == "http://dbapi:3000/rpc/ratchet", "Use the disposable Compose project")
    with HTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        test = scenario(phases, minutes, server)
        try:
            test.run()
        finally:
            test.kill()
            server.shutdown()


if __name__ == "__main__":
    main(Soak)

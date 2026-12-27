"""Lose both the first timed report's acknowledgement and its recovery acknowledgement."""

import json
import os
from http.server import BaseHTTPRequestHandler
from threading import Event, Thread

from mission_outage import Database
from mission_soak import Soak, main, now, post, require


class Barrier(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        db = self.server
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        result, _ = post("dbapi:3000", "/rpc/ratchet", data)
        report = (data["op"] == "append" and data["k"] == "sessions/soak"
                  and json.loads(data["v"]).get("base") == 0)
        # Match the exact active revision. A later worker claim must not
        # count as the write that closed the interrupted attempt.
        recovery = (data["op"] == "task-write" and data["k"] == db.revision
                    and result["value"] == "saved")
        if report or recovery:
            entered, release = db.waiting
            entered.set()
            require(release.wait(45), "Engine was not killed at the commit barrier")
            return
        raw = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def transcript():
    record, _ = post("dbapi:3000", "/rpc/ratchet", dict(
        op="get", ns=os.environ["RATCHET_NAMESPACE"], k="sessions/soak", v=""))
    return [json.loads(line) for line in record["value"].splitlines()]


class Single(Soak):
    def run(self):
        require((self.phases, self.minutes) == (3, 1), "Expected three phases with one minute between samples")
        with Database(("127.0.0.1", 0), Barrier) as db:
            self.db = db
            db.failed = Event()
            db.revision = None
            db.waiting = Event(), Event()
            self.db_url = f"http://127.0.0.1:{db.server_port}/rpc/ratchet"
            Thread(target=db.serve_forever, daemon=True).start()
            try:
                super().run()
            finally:
                self.kill()
                db.shutdown()
            require(not db.failed.is_set(), "Unexpected gateway error")

    def kill(self):
        if self.engine is not None:
            super().kill()
            # Soak also uses this hook when it kills the recovering engine.
            self.db.waiting[1].set()

    def restart_at(self, phase):
        require(self.db.waiting[0].wait(15), "Missing first report commit")
        active = self.checkpoint()
        require(active["completed"] == 0 and active["active"] == 1 and active["attempt"],
                "The first report was already checkpointed")
        require(active["callsUsed"] == active["meteredCalls"] == len(self.peer.arrivals) == 1
                and active["reportedTokens"] == 17, "Unexpected usage before the first crash")
        self.first = transcript()
        header, report = self.first
        require(header["role"] == "user" and header["phase"] == 1 and header["taskRun"] == self.run_id,
                "Wrong first phase header")
        require(report["role"] == "assistant" and report["content"] == self.reports[0]
                and report["taskReport"] == self.run_id and report["base"] == 0
                and report["attempt"] == active["attempt"], "Wrong first report")
        require(self.peer.arrivals[0] <= report["time"] <= now(), "Misdated first report")
        self.kill()
        print("Stopped after the first report commit. One request, no checkpoint.")

        self.db.revision = active["revision"]
        self.db.waiting = Event(), Event()
        self.launch()
        require(self.db.waiting[0].wait(15), "Startup did not close the interrupted attempt")
        require(header.get("taskAttempt") == active["attempt"], "Unbound first phase header")
        closed = self.checkpoint()
        self.verify_progress(closed, 1, 1)
        require(closed["active"] == 0 and closed["attempt"] == "" and closed["checkpoint"] == self.reports[0],
                "Recovery did not preserve the first checkpoint")
        require(closed["revision"] != active["revision"] and closed["resumeOwner"] == active["resumeOwner"],
                "Expected a recovered checkpoint before the worker claim")
        require(closed["lastReportAt"] == report["time"] and closed["nextPhaseAt"] == report["time"] + 60_000,
                "Recovery moved the original observation deadline")
        require(transcript() == self.first, "Recovery rewrote the first exchange")

        # The shared timer test kills this process while its ACK is blocked,
        # then checks the new owner, workspace wait and exact request times.
        self.db_url = os.environ["RATCHET_DB_URL"]
        super().restart_at(phase)

    def verify_progress(self, record, completed, calls):
        super().verify_progress(record, completed, calls)
        if completed != self.phases:
            return
        require(self.restarts == 2, "Expected two engine restarts")
        rows = transcript()
        require(rows[:2] == self.first and [row["role"] for row in rows] == ["user", "assistant"] * 3,
                "Missing, changed or repeated exchange")
        require([row["phase"] for row in rows[::2]] == [1, 2, 3], "Wrong phase order")
        prompts = [json.loads(data)[-1]["content"] for data in self.peer.prompts]
        for prompt, phase in zip(prompts, (1, 2, 3, 3), strict=True):
            require(f"Read-only task · phase {phase} of 3" in prompt, "Unexpected provider phase")
        require(self.reports[0] in prompts[1] and str(self.first[1]["time"]) in prompts[1],
                "The second observation lost the first report or its timestamp")
        require(self.reports[2] not in prompts[2] and all(text in prompts[3] for text in self.reports),
                "Expected synthesis followed by independent review of the draft")


if __name__ == "__main__":
    main(Single)

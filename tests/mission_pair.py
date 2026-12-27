"""Kill the engine after each of three real PostgreSQL commits in one parallel mission."""

import json
import re
from http.server import BaseHTTPRequestHandler
from threading import Event, Thread

from mission_outage import Database
from mission_soak import Fixture, Soak, engine_digest, main, post, require


ROOT = "Inventory complete."
PLAN = f"1. Plan\n2. Check code [after 1]\n3. Check docs [after 1]\n4. Summarize\n\n{ROOT}"
CODE = "The code retries once."
DOCS = "The manual says twice."
SUMMARY = "Update the manual to say once."


class Research(Fixture):
    def answer(self, index, messages):
        # Either researcher can reach the provider first.
        prompt = messages[-1]["content"]
        phase = int(re.search(r"Read-only task · phase (\d) of 4", prompt)[1])
        if index in (1, 2):
            require(phase in (2, 3) and ROOT in prompt, "Unexpected research request")
            return CODE if phase == 2 else DOCS
        if index >= 3:
            require(phase == 4 and all(text in prompt for text in (ROOT, CODE, DOCS)),
                    "Synthesis or review lost evidence")
            require((SUMMARY in prompt) == (index == 4), "Expected a draft followed by review")
        return super().answer(index, messages)


def boundary(data, result):
    op = data["op"]
    if op == "append" and data["k"] == "sessions/soak":
        row = json.loads(data["v"])
        if row.get("base") == 1 and row.get("content") == CODE:
            return "primary"
    if op == "task-write" and result["value"] == "saved":
        task = json.loads(data["v"])
        if task["completed"] == 1 and task.get("staged") == 3 and task["active"]:
            return "held"
        if task["completed"] == 2 and task.get("staged") == 3 and not task["active"]:
            return "join"
    if op == "task-publish" and result["value"] == "saved":
        return "sibling"
    return None


class Barrier(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        db = self.server
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        result, _ = post("dbapi:3000", "/rpc/ratchet", data)
        name = boundary(data, result)
        if name and name == db.target:
            # The engine will die without seeing this acknowledgement.
            entered, release = db.waiting
            entered.set()
            require(release.wait(25), "Crash barrier timed out")
            return
        raw = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
        if name == "held":
            db.staged.set()


class Pair(Soak):
    def run(self):
        require(self.phases == 4, "Expected planner, two researchers and synthesis")
        self.reports = [ROOT, CODE, DOCS, SUMMARY]
        self.peer.answers = [PLAN, CODE, DOCS, SUMMARY, "PASS\nBoth findings support the draft."]
        with Database(("127.0.0.1", 0), Barrier) as db:
            db.failed, db.staged = Event(), Event()
            self.db_url = f"http://127.0.0.1:{db.server_port}/rpc/ratchet"
            db.target = "primary"
            db.waiting = Event(), Event()
            Thread(target=db.serve_forever, daemon=True).start()
            try:
                self.launch(first=True)
                self.api("config", provider="local", model="fixture", toolProtocol="native",
                         token="", tools="read", steps="2")
                task = self.api("taskStart", id="soak", prompt="Compare the code with the manual.",
                                phases=4, parallelism=2, callLimit=5, review=1, autoResume=1)
                self.run_id = task["runId"]
                for completed, target in enumerate(("join", "sibling", "finish"), 1):
                    self.crash(db, completed)
                    db.target = target
                    db.waiting = Event(), Event()
                    self.launch()
                self.wait_for("final approval", lambda: self.checkpoint()["status"] == "completed")
                done = self.checkpoint()
                self.verify_progress(done, 4, 5)
                require(done["reviewState"] == "approved", "Missing final review")
                require(not db.failed.is_set() and self.restarts == 3 and self.digest == engine_digest(),
                        "Unexpected gateway error, engine or restart count")
                rows = self.api("messages", id="soak")
                require([row.get("phase") for row in rows if row["role"] == "user"] == [1, 2, 3, 4],
                        "Duplicated or missing phase header")
                require([row["content"] for row in rows if row["role"] == "assistant"] ==
                        [PLAN, CODE, DOCS, SUMMARY], "Wrong report order or duplicate")
                print(json.dumps(dict(engine=self.digest, phases=4, restarts=self.restarts,
                                      requests=len(self.peer.arrivals), review=done["reviewState"])))
            finally:
                self.kill()
                db.waiting[1].set()
                db.shutdown()

    def crash(self, db, completed):
        require(db.waiting[0].wait(15), f"Missing {db.target} commit")
        if completed == 1:
            require(db.staged.wait(10), "The sibling report was never acknowledged")
        task = self.checkpoint()
        self.verify_progress(task, completed, 3)
        if completed < 3:
            require(task["held"]["report"] == DOCS, "Missing sibling evidence")
        if completed == 1:
            require(task["active"] == 1 and task["attempt"], "No active research pair")
            self.before = task
        elif completed == 2:
            require(task["active"] == 0 and task["attempt"] == "" and task["held"] == self.before["held"]
                    and task["held"]["attempt"] == self.before["attempt"], "Wrong research attempt")
            require(task["revision"] != self.before["revision"] and task["resumeOwner"] == self.before["resumeOwner"],
                    "Expected the join before the new worker claim")
        else:
            require("held" not in task and "staged" not in task, "Sibling did not publish")
            require(task["resumeOwner"] != self.before["resumeOwner"], "Worker did not acquire the mission")
        self.kill()
        db.waiting[1].set()
        print(f"Stopped after {db.target} commit. Saved phases {completed}/4. Requests 3/5.")


if __name__ == "__main__":
    main(Pair, Research)

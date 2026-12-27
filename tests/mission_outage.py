"""Lose a manual write ACK, then interrupt both discovery and the idle worker's reads."""

import fcntl
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Event, Thread

from mission_soak import Soak, main, now, post, require


class Database(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        self.failed.set()
        super().handle_error(request, client_address)


class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        db = self.server
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        op = data["op"]
        if db.stage == "manual" and op == "tenants":
            db.scanning.set()
            require(db.release.wait(15), "Manual resume did not finish")
        idle = False
        if db.stage == "recover" and op == "get" and data["k"] == "task":
            db.reads += 1
            if db.reads == 1:
                # This read never reaches PostgreSQL.
                self.send_error(503)
                return
            idle = db.claim is not None and not db.reentered.is_set()
            if idle and db.idle_failures < 2:
                db.idle_failures += 1
                self.send_error(503)
                return

        if db.stage == "recover" and op == "task-write":
            if db.claim_reads is None:
                db.claim_reads = db.reads
            if now() < db.deadline:
                db.idle_writes += 1
        delayed_scan = db.stage == "manual" and db.release.is_set() and op == "get" and data["k"] == "task"
        result, _ = post("dbapi:3000", "/rpc/ratchet", data)
        if op == "task-write":
            if db.stage == "manual":
                db.manual_writes += 1
                if db.manual_writes == 1 and result["value"] == "saved":
                    # The transaction committed. Hide just its acknowledgement.
                    db.lost.set()
                    self.send_error(503)
                    return
            elif db.claim is None and result["value"] == "saved":
                db.claim = json.loads(data["v"])
        raw = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
        if idle:
            db.reread = json.loads(result["value"])
            db.reentered.set()
        # Record the scanner's first read, even if a buggy worker then
        # overwrites the claim and reads the new revision.
        if delayed_scan and not db.served.is_set():
            db.observed = json.loads(result["value"])["revision"]
            db.served.set()


def scan_finished():
    with Path(".ratchet/task_startup").open("r") as marker:
        try:
            fcntl.flock(marker, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            return False


class Outage(Soak):
    def run(self):
        require(self.phases == 3, "The outage scenario uses exactly one scheduled gap")
        with Database(("127.0.0.1", 0), Gateway) as db:
            self.db = db
            db.stage = "manual"
            db.manual_writes = db.reads = 0
            db.claim_reads = db.claim = None
            db.idle_failures = db.idle_writes = 0
            db.reentered = Event()
            db.scanning, db.release, db.lost = Event(), Event(), Event()
            db.served, db.failed = Event(), Event()
            Thread(target=db.serve_forever, daemon=True).start()
            try:
                super().run()
            finally:
                db.release.set()
                self.kill()
                db.shutdown()
            require(not db.failed.is_set(), "A gateway request failed unexpectedly")

    def launch(self, first=False):
        super().launch(first)
        db = self.db
        if db.stage != "recover":
            return
        # taskStatus also reads the task. Keep the driver's first status
        # request behind the worker's own successful read after both 503s.
        require(db.reentered.wait(20), f"Idle worker did not recover after {db.idle_failures} failed reads")
        require(db.idle_failures == 2 and db.reread == db.claim == self.checkpoint(),
                "Idle worker did not reread the same PostgreSQL checkpoint")
        require(db.claim["active"] == 0 and db.claim["attempt"] == "" and db.claim["nextPhaseAt"] == db.deadline > now(),
                "Expected an idle claim before the original deadline")
        self.verify_progress(db.claim, 1, 1)

    def restart_at(self, phase):
        self.wait_for("the first report", lambda: self.checkpoint()["completed"] == phase)
        before = self.checkpoint()
        self.kill()
        # Only the engine routes requests through this test gateway. All
        # checkpoint assertions read PostgreSQL independently via PostgREST.
        db = self.db
        self.db_url = f"http://127.0.0.1:{db.server_port}/rpc/ratchet"
        self.launch()
        require(db.scanning.wait(5), "Startup discovery did not reach the gateway")
        try:
            self.api("taskResume", runId=self.run_id, completed=phase, reviewKey=before["reviewKey"])
        except RuntimeError as error:
            require(str(error) == "taskResume returned HTTP 400" and db.lost.is_set(),
                    "Expected the manual claim to commit and lose its acknowledgement")
        else:
            raise RuntimeError("Manual resume reported success after losing its acknowledgement")
        claimed = self.checkpoint()
        require(claimed["revision"] != before["revision"] and claimed["resumeOwner"] != before["resumeOwner"],
                "PostgreSQL did not persist the manual claim")
        require(claimed["nextPhaseAt"] == before["nextPhaseAt"], "Manual claim shifted the timer")
        db.release.set()
        self.wait_for("the delayed scan to finish", scan_finished)
        require(db.served.wait(2) and db.observed == claimed["revision"],
                "The delayed scanner never read the committed manual claim")
        require(self.api("taskStatus")["status"] == "interrupted", "Startup adopted the manual claim")
        require(db.manual_writes == 1 and self.checkpoint() == claimed, "Startup repeated the write")
        self.verify_progress(claimed, phase, phase)
        print("Manual launch committed once. The delayed scan left the checkpoint interrupted.")

        db.deadline = before["nextPhaseAt"]
        db.stage = "recover"
        super().restart_at(phase)
        require(db.claim_reads == 3, "Expected a 503, one discovery retry and one admission read")
        require(db.idle_writes == 1, "Expected only the automatic claim before the deadline")
        print("Recovered from one discovery 503 and two idle 503s without moving the deadline.")


if __name__ == "__main__":
    main(Outage)

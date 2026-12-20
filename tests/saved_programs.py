"""Exercise the compiled engine's persistence boundary with offline protocol peers.

The runner here deliberately supplies contradictory receipts. This fixture
does not compile any program or make any claim about actual verification.
"""

import json
import os
import subprocess
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import TCPServer
from threading import Thread

from runner_frames import InvalidReply, frame
from receipts import peer
from receipts.calendar_checks import CalendarChecks
from receipts.report_checks import ReportChecks, installed
from receipts.interruptions import Interruptions


OLD = "a" * 64
NEW = "b" * 64
TOOL = "fn transform(s: &str) -> String { s.to_string() }"
SCRIPT = 'fn run() { println!("sample"); }'
SCHEDULE = dict(id="daily", title="Daily", script=SCRIPT, cron="0 6 * * *", offset="0")
CHANGED = "The verified program changed"


class Records(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/v1/chat/completions":
            self.server.requests.append(data)
            self.respond({"choices": [{"message": {"content": self.server.answer}}]})
            return
        records = self.server.records
        op, key, value = data["op"], data["k"], data["v"]
        result = ""
        if op in ("report-tool", "chat-tool"):
            return installed(self, key, chat=op == "chat-tool")
        if op.startswith("run-"):
            return peer.handle(self, op, key, value)
        if op == "get":
            result = records.get(key, "")
        elif op == "put":
            records[key] = value
        elif op == "append":
            if getattr(self.server, "refuse", None) == key:
                self.send_error(503)
                self.server.refusals += 1
                return
            records[key] = records.get(key, "") + value
        elif op == "delete":
            records.pop(key, None)
        elif op == "list":
            result = "\n".join(k[len(key):] for k in records if k.startswith(key))
        elif op == "tenants":
            result = "default"
        elif op == "load-settings":
            result = self.server.settings
        elif op != "health":
            self.send_error(400)
            return
        self.respond({"value": result})

    def respond(self, value):
        body = json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def report(digest=OLD, line="sample"):
    return frame(verdict="passed", sha256=digest) + frame(line=line) + frame(done=True)


class SavedPrograms(Interruptions, ReportChecks, CalendarChecks, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = HTTPServer(("127.0.0.1", 0), Records)
        cls.peer = TCPServer(("127.0.0.1", 0), InvalidReply)
        for server in (cls.db, cls.peer):
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)
            Thread(target=server.serve_forever, daemon=True).start()
        cls.env = dict(os.environ, RATCHET_DB_URL=f"http://127.0.0.1:{cls.db.server_port}/rpc",
                       RATCHET_RUNNER=f"127.0.0.1:{cls.peer.server_address[1]}")

    def setUp(self):
        self.db.records = {}
        self.db.settings = ""
        self.db.requests = []
        self.db.refuse = None
        self.db.refusals = 0
        self.db.after = self.db.before = None
        self.db.substitute = {}
        self.env = dict(self.env, RATCHET_URL=f"http://127.0.0.1:{self.db.server_port}/v1/chat/completions")
        self.peer.requests = []
        self.peer.replies = []

    def seed_run(self):
        self.db.records["jobs/daily"] = json.dumps(dict(SCHEDULE, prompt="", next=0, executable=OLD))
        self.report_frame = report()

    def call(self, op, args, replies=(), error=None):
        self.peer.requests = []
        self.peer.replies = list(replies)
        # An untrusted request must not be able to choose the persisted pin.
        # Event and chat report trials require a separate explicit equality check against
        # the editor's proof. Keep injecting an unrelated runner override.
        confirmation = args.get("proof") if op in ("previewEventMinutes", "previewRunReport") else NEW
        payload = json.dumps(dict(args, op=op, proof=confirmation, reviewed=NEW))
        result = subprocess.run(["/engine", "api", payload], env=self.env, capture_output=True, timeout=15)
        if error is not None:
            self.assertEqual(result.returncode, 1, op)
            self.assertFalse(result.stdout)
            self.assertIn(error, result.stderr.decode())
        else:
            self.assertEqual(result.returncode, 0, (op, result.stderr[:200]))
        self.assertEqual(len(self.peer.requests), len(replies), op)
        return result.stdout

    def pins(self, *digests):
        self.assertEqual([r.get("reviewed") for r in self.peer.requests], list(digests))

    def approve(self, card, replies):
        self.db.records["sessions/review"] = json.dumps({"role": "plan", "content": json.dumps(card)}) + "\n"
        self.call("decidePlan", dict(card, id="review", decision="save"), replies)
        self.pins(*[OLD] * len(replies))

    def install(self):
        card = dict(kind="tool", title="echo_text", token="t", script=TOOL, example="sample",
                    sample="sample", proof=OLD, outputCheck="input")
        self.approve(card, [report(), report(line="different"), report(line="different")])

    def test_installed_transform_uses_reviewed_binary(self):
        self.install()
        saved = self.db.records["custom/echo_text"]
        self.assertEqual(json.loads(self.call("toolSource", dict(id="echo_text"))), TOOL)
        for op in ("verifyTool", "previewTool", "chat"):
            with self.subTest(op=op):
                args = dict(id="echo_text", input="/use echo_text sample", script=TOOL)
                self.call(op, args, [report(NEW)], CHANGED)
                self.pins(OLD)
                self.call(op, args, [report()])
                self.pins(OLD)
                self.assertEqual(self.db.records["custom/echo_text"], saved)

    def test_generated_job_rejects_a_new_binary_at_manual_run(self):
        card = dict(SCHEDULE, token="daily", prompt="report", proof=OLD)
        self.approve(card, [report()])
        request = dict(SCHEDULE, receipt="status", ok=True)
        status = json.loads(self.call("runJob", request, [report(NEW, "unreviewed")]))
        self.assertEqual(status, {"id": "daily", "ok": False})
        history = json.loads(self.db.records["jobs"])
        self.assertFalse(history["ok"])
        self.assertIn(CHANGED, history["result"])
        self.assertNotIn("unreviewed", self.db.records["sessions/job-daily"])
        self.pins(OLD)

    def test_model_calls_cannot_finish_a_report_with_another_request(self):
        self.db.settings = json.dumps(dict(provider="local", model="fixture", steps="1", tools="list", token=""))
        for kind in ("agent", "ask"):
            frame_data = report(line=f"@hex\t{kind}\tSummarize")
            for answer, expected in [('{"tool":"list","path":"."}', False),
                                     ('<tool_call>list</tool_call>', False), ("Done", True)]:
                with self.subTest(kind=kind, answer=answer):
                    job = dict(SCHEDULE, prompt="", script=f'fn run() {{ hex::{kind}("Summarize"); }}',
                               next=0, executable=OLD)
                    self.db.records["jobs/daily"] = json.dumps(job)
                    self.db.answer = answer
                    self.db.requests = []
                    result = self.call("runJob", dict(id="daily", receipt="status"), [frame_data])
                    self.pins(OLD)
                    self.assertEqual(len(self.db.requests), 1)
                    self.assertNotIn("tools", self.db.requests[0])
                    event = json.loads(self.db.records["jobs"].splitlines()[-1])
                    self.assertIs(event["ok"], expected)
                    self.assertEqual(json.loads(result), {"id": "daily", "ok": expected})
                    if expected:
                        self.assertEqual(event["result"], answer)
                    else:
                        self.assertIn("stopped without a final answer", event["result"])
                        self.assertNotIn(answer, event["result"])

    def test_metadata_edits_and_resume_cannot_rebind(self):
        self.call("createJob", SCHEDULE, [report()])
        self.pins(None)
        for op in ("editJob", "resumeJob", "verifyScript", "previewScript", "testScript"):
            with self.subTest(op=op):
                self.call("pauseJob", SCHEDULE)
                old = self.db.records["jobs/daily"]
                self.call(op, dict(SCHEDULE, base=json.loads(old), cron="5 7 * * *"), [report(NEW)], CHANGED)
                self.pins(OLD)
                self.assertEqual(self.db.records["jobs/daily"], old)

    def test_stale_edit_never_rolls_back_a_new_program_or_snapshot(self):
        self.call("createJob", SCHEDULE, [report()])
        first = json.loads(self.db.records["jobs/daily"])
        self.call("pauseJob", SCHEDULE)
        update = dict(SCHEDULE, base=first, script='fn run() { println!("new"); }')
        self.call("editJob", update, [report(NEW, "new")])
        latest = json.loads(self.db.records["jobs/daily"])
        self.assertEqual(latest["next"], 0)
        self.assertEqual(latest["executable"], NEW)
        self.db.records["snapshot/daily/0"] = "new scan"
        before = self.db.records.copy()
        stale = dict(SCHEDULE, title="Rename only")
        self.call("editJob", stale, error="Task changed")
        incomplete = [{k: v for k, v in latest.items() if k != key}
                      for key in ("id", "prompt", "title", "cron", "offset", "script", "executable")]
        for value in (None, {}, first, *incomplete, dict(latest, id="other"), dict(latest, executable=None),
                      dict(latest, executable="broken"), dict(latest, executable=OLD), dict(latest, script=SCRIPT),
                      dict(latest, title="Old title"), dict(latest, cron="5 7 * * *"),
                      dict(latest, offset="360"), dict(latest, prompt="Old report")):
            with self.subTest(value=value):
                self.call("editJob", dict(stale, base=value), error="Task changed")
                self.assertEqual(self.db.records, before)
        self.call("editJob", dict(latest, base=latest, title="Current"), [report(NEW, "new")])
        self.pins(NEW)
        self.assertEqual(self.db.records["snapshot/daily/0"], "new scan")

    def test_replaced_source_gets_a_new_server_identity(self):
        self.call("createJob", SCHEDULE, [report()])
        self.assertEqual(json.loads(self.db.records["jobs/daily"])["executable"], OLD)
        self.call("pauseJob", SCHEDULE)
        base = json.loads(self.db.records["jobs/daily"])
        self.call("editJob", dict(SCHEDULE, base=base, cron="0 9 * * *"), [report()])
        self.pins(OLD)
        original = self.db.records["jobs/daily"]
        revised = dict(SCHEDULE, base=json.loads(original), script='fn run() { println!("updated"); }')
        self.call("editJob", revised, [frame(build="rattle build: rejected")], "rejected")
        self.assertEqual(self.db.records["jobs/daily"], original)
        self.call("editJob", revised, [report(NEW, "updated")])
        self.pins(None)
        task = json.loads(self.db.records["jobs/daily"])
        self.assertEqual(task["executable"], NEW)
        self.assertEqual(task["next"], 0)
        self.call("resumeJob", SCHEDULE, [report(NEW, "updated")])
        self.pins(NEW)
        self.call("runJob", SCHEDULE, [report(OLD)])
        self.pins(NEW)
        self.assertFalse(json.loads(self.db.records["jobs"])["ok"])
        request = dict(SCHEDULE, receipt="status", ok=False)
        status = json.loads(self.call("runJob", request, [report(NEW, "updated")]))
        self.assertEqual(status, {"id": "daily", "ok": True})
        self.pins(NEW)
        result = json.loads(self.db.records["jobs"].splitlines()[-1])
        self.assertTrue(result["ok"])
        self.assertEqual(result["result"], "updated")

    def test_legacy_sources_and_counts_keep_their_checks(self):
        self.db.records["custom/echo_text"] = TOOL
        args = dict(id="echo_text", script=TOOL, input="sample")
        self.call("previewTool", args, [report()])
        self.pins(None)
        self.db.records["custom/echo_text"] = "ratchet:count:v1:bytes\n" + TOOL
        self.call("previewTool", args, [report(line="1")], "does not match the selected unit")
        self.pins(None)
        self.call("previewTool", args, [report(line="6")])
        self.pins(None)
        self.db.records["jobs/daily"] = json.dumps(dict(SCHEDULE, prompt="", next=0))
        self.call("pauseJob", SCHEDULE)
        self.assertNotIn("executable", json.loads(self.db.records["jobs/daily"]))
        self.call("resumeJob", SCHEDULE, [report()])
        self.pins(None)
        self.call("runJob", SCHEDULE, [report()])
        self.pins(OLD)

    def test_packing_requires_a_minimal_sufficient_count_on_every_input(self):
        request = dict(id="ship", input="How many cartons of 11 are needed for 57 units?", localOnly=True)
        wrong = "did not match the requested rule"
        values = (57, 0, 0, 1, 10, 11, 12, 2**32 - 1)
        replies = [report(line=str(n // 11 + bool(n % 11))) for n in values]
        # An undersized or wasteful plan, a noncanonical count, or a full
        # extra carton at the exact boundary must never reach approval.
        for bad in ("5", "7", "06", "6 cartons", "4294967295", "4294967296"):
            self.call("chat", request, [report(line=bad)], wrong)
            self.pins(None)
        self.call("chat", request, replies[:5] + [report(line="2")], wrong)
        self.pins(None, *[OLD] * 5)
        self.call("chat", request, replies[:-1] + [report(line="0")], wrong)
        rows = [json.loads(row) for row in self.db.records["sessions/ship"].splitlines()]
        self.assertNotIn("plan", [row["role"] for row in rows])
        self.assertFalse(any(key.startswith("custom/") for key in self.db.records))
        self.call("chat", request, replies)
        rows = [json.loads(row) for row in self.db.records["sessions/ship"].splitlines()]
        card = json.loads(next(row["content"] for row in rows if row["role"] == "plan"))
        self.approve(card, replies)
        changed = dict(request, input="Сколько ящиков по 11 штук нужно для 55 предметов?")
        self.call("chat", changed, [replies[0]], wrong)
        self.pins(OLD)
        self.call("chat", changed, [report(NEW, "5")], CHANGED)
        self.pins(OLD)
        self.assertEqual(json.loads(self.call("chat", changed, [report(OLD, "5")])), "5 (по 11)")
        self.pins(OLD)
        key = "custom/" + card["title"]
        self.db.records[key] = self.db.records[key].replace("packs_of_11", "packs_of_12")
        self.call("chat", changed, error="Another tool already uses this name")
        self.assertEqual(self.db.requests, [])

    def test_duration_checks_the_largest_probe_and_each_saved_result(self):
        request = dict(id="span", input="Convert 17 weeks to seconds", localOnly=True)
        wrong = "did not match the requested rule"
        # First input, zero, a stable repeat, one, interior, last two u32s.
        values = (17, 0, 0, 1, 23, 2**32 - 2, 2**32 - 1)
        replies = [report(line=str(n * 7 * 24 * 60 * 60)) for n in values]
        self.call("chat", request, [report(line="0010281600")], wrong)
        self.call("chat", request, replies[:-1] + [report(line="0")], wrong)
        self.pins(None, *[OLD] * 6)
        rows = [json.loads(row) for row in self.db.records["sessions/span"].splitlines()]
        self.assertNotIn("plan", [row["role"] for row in rows])
        self.assertFalse(any(key.startswith("custom/") for key in self.db.records))
        self.call("chat", request, replies)
        rows = [json.loads(row) for row in self.db.records["sessions/span"].splitlines()]
        card = json.loads(next(row["content"] for row in rows if row["role"] == "plan"))
        self.approve(card, replies)
        trial = dict(id=card["title"], script=card["script"])
        for bad in ("", "1.5", "+3", "-0", "4294967296", "11\n", "１２"):
            self.call("previewTool", dict(trial, input=bad), error="whole number")
        # A previous correct result, even with its real pin, is wrong for new input.
        changed = dict(request, input="How many seconds are in 1 week?")
        self.call("chat", changed, [replies[0]], wrong)
        self.pins(OLD)
        self.call("chat", changed, [report(NEW, "604800")], CHANGED)
        self.pins(OLD)
        self.assertEqual(json.loads(self.call("chat", changed, [replies[3]])), "604800 seconds")
        self.pins(OLD)
        self.assertFalse(self.db.requests)

    def test_limit_checker_rejects_bad_first_answers_and_boundary_failures(self):
        args = dict(id="size", input="Does this fit in 3 bytes: abc")
        wrong = "did not match the requested rule"
        self.call("chat", args, [report(line="false")], wrong)
        self.pins(None)
        # Example, empty, mixed Unicode, repeat, below, on, above.
        replies = [report(line=word) for word in ("true", "true", "false", "false", "true", "true")]
        self.call("chat", args, replies + [report(line="true")], wrong)
        self.pins(None, *[OLD] * 6)
        self.call("chat", args, replies + [report(NEW, "false")], CHANGED)
        history = self.db.records["sessions/size"].splitlines()
        self.assertNotIn("plan", [json.loads(row)["role"] for row in history])
        self.assertFalse(any(key.startswith("custom/") for key in self.db.records))
        self.assertFalse(self.db.requests)

    def test_limit_reuse_requires_the_same_rule_pin_and_checked_answer(self):
        request = dict(id="size", input="Does this fit in 3 bytes: abc")
        replies = [report(line=word) for word in ("true", "true", "false", "false", "true", "true", "false")]
        self.call("chat", request, replies)
        messages = [json.loads(row) for row in self.db.records["sessions/size"].splitlines()]
        card = json.loads(next(row["content"] for row in messages if row["role"] == "plan"))
        self.approve(card, replies)
        key = "custom/" + card["title"]
        installed = self.db.records[key]
        self.assertNotIn("abc", installed)
        # One CLI engine process per call. No in-memory lookup or prior result.
        changed = dict(request, input="Does this fit in 3 bytes: 🥭")
        for broken in ("", "b" * 63, "g" * 64):
            self.db.marker = broken
            self.call("chat", changed, error="Invalid stored program identity")
            self.pins()
        del self.db.marker
        self.call("chat", changed, [report(NEW, "false")], CHANGED)
        self.pins(OLD)
        self.call("chat", changed, [report(line="true")], "did not match the requested rule")
        self.pins(OLD)
        self.assertTrue(json.loads(self.call("chat", changed, [report(line="false")])).startswith("No."))
        self.pins(OLD)
        for record in (TOOL, card["script"], installed.replace(card["script"], TOOL)):
            self.db.records[key] = record
            self.call("chat", changed, error="Another tool")
            self.assertEqual(self.db.records[key], record)
        self.assertFalse(self.db.requests)

    def test_saved_count_keeps_its_unit_and_proof(self):
        source = "fn transform(s: &str) -> String { s.len().to_string() }"
        card = dict(kind="tool", title="length", token="size", script=source, example="abc",
                    sample="3", proof=OLD, measurement="bytes", outputCheck="input")
        size = len("  é\n猫\t🌐 é\r\n".encode())
        self.approve(card, [report(line=str(i)) for i in (3, 0, 0, size)])
        args = dict(id="length", input="雪", script=source, measurement="scalars")
        self.assertEqual(json.loads(self.call("toolSource", args)), source)
        self.call("previewTool", args, [report(line="1")], "does not match the selected unit")
        self.pins(OLD)
        self.call("previewTool", args, [report(NEW, "3")], CHANGED)
        self.pins(OLD)
        trial = json.loads(self.call("previewTool", args, [report(line="3")]))
        self.assertEqual(trial, dict(proof=OLD, output="3"))
        self.pins(OLD)

    def test_malformed_identities_cannot_be_treated_as_missing(self):
        self.install()
        record = self.db.records["custom/echo_text"]
        self.assertIn(OLD, record)
        for digest in ("", OLD[:63], "z" * 64, OLD * 2):
            self.db.records["custom/echo_text"] = record.replace(OLD, digest)
            self.call("previewTool", dict(id="echo_text", script=TOOL), error="Invalid stored")
        for digest in (False, 123, None, {}, "", "z" * 64, OLD[:63]):
            record = json.dumps(dict(SCHEDULE, prompt="", next=0, executable=digest))
            self.db.records["jobs/daily"] = record
            self.call("resumeJob", SCHEDULE, error="executable" if not isinstance(digest, str) else "Invalid stored")
            self.assertEqual(self.db.records["jobs/daily"], record)

    def test_interrupted_report_does_not_repeat_a_reserved_occurrence(self):
        def serve_until(observed):
            process = subprocess.Popen(["/engine", "serve"], env=self.env, stdout=subprocess.DEVNULL)
            try:
                deadline = time.monotonic() + 40
                while not observed() and time.monotonic() < deadline:
                    self.assertIsNone(process.poll())
                    time.sleep(0.2)
                self.assertTrue(observed())
            finally:
                process.terminate()
                process.wait(timeout=10)

        # Keep the real next occurrence well outside the restart window.
        schedule = dict(SCHEDULE, cron=f"0 {(time.gmtime().tm_hour + 6) % 24} * * *")
        self.call("createJob", schedule, [report()])
        job = json.loads(self.db.records["jobs/daily"])
        self.db.records["jobs/daily"] = json.dumps(dict(job, next=1))
        self.peer.requests = []
        self.peer.replies = [report(OLD, "first occurrence")]
        self.db.refuse = "sessions/job-daily"
        self.db.refusals = 0
        serve_until(lambda: self.db.refusals > 0)
        self.pins(OLD)
        next_run = json.loads(self.db.records["jobs/daily"])["next"]
        self.assertGreater(next_run, 1)
        # Another due job witnesses a complete scheduler pass after restart.
        self.db.refuse = None
        self.db.records["jobs/second"] = json.dumps(dict(job, id="second", next=1))
        self.peer.replies = [report(OLD, "second occurrence")]
        serve_until(lambda: "second occurrence" in self.db.records.get("jobs", ""))
        self.pins(OLD, OLD)
        self.assertEqual(json.loads(self.db.records["jobs/daily"])["next"], next_run)
        events = [json.loads(row) for row in self.db.records["jobs"].splitlines()]
        self.assertTrue(any(event["id"] == "second" and event["ok"] for event in events))
        self.assertEqual([e["id"] for e in events], ["daily", "second"])
        first = events[0]
        self.assertTrue(first["recovered"] and first["ok"])
        self.assertEqual(first["executable"], OLD)
        self.assertEqual(first["scheduledFor"], 1)
        self.assertNotEqual(first["runId"], events[1]["runId"])
        message = json.loads(self.db.records["sessions/job-daily"])
        self.assertEqual(message["runId"], first["runId"])
        self.assertEqual(message["content"], "first occurrence")
        self.assertEqual(first["result"], message["content"])
        self.assertNotIn("pending-runs/daily", self.db.records)
        self.assertNotIn("second occurrence", self.db.records.get("sessions/job-daily", ""))

    def test_due_run_keeps_approval_when_advancing_the_clock(self):
        self.call("createJob", SCHEDULE, [report()])
        job = json.loads(self.db.records["jobs/daily"])
        self.db.records["jobs/daily"] = json.dumps(dict(job, next=1))
        self.peer.requests = []
        self.peer.replies = [report(NEW, "unreviewed")]
        process = subprocess.Popen(["/engine", "serve"], env=self.env, stdout=subprocess.DEVNULL)
        try:
            deadline = time.monotonic() + 40
            while "jobs" not in self.db.records and time.monotonic() < deadline:
                self.assertIsNone(process.poll())
                time.sleep(0.2)
            self.assertIn("jobs", self.db.records)
        finally:
            process.terminate()
            process.wait(timeout=10)
        self.pins(OLD)
        advanced = json.loads(self.db.records["jobs/daily"])
        self.assertGreater(advanced["next"], 1)
        self.assertEqual(advanced["executable"], OLD)
        event = json.loads(self.db.records["jobs"])
        self.assertFalse(event["ok"])
        self.assertIn(CHANGED, event["result"])
        self.assertNotIn("unreviewed", self.db.records["sessions/job-daily"])


if __name__ == "__main__":
    unittest.main()

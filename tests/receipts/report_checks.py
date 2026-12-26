"""Inject inconsistent receipts and runner responses at a local report boundary."""

from hashlib import sha256
import json
from unittest.mock import patch
from uuid import UUID
from runner_frames import frame

PIN = "a" * 64
VERSION = "ef" * 16


def answer(number, proof=PIN):
    return frame(verdict="passed", sha256=proof) + frame(line=str(number)) + frame(done=True)


def installed(handler, key, *, chat):
    server = handler.server
    record = server.records.get("custom/" + key)
    generation = getattr(server, "generation", VERSION)
    marker = sha256(generation.encode("ascii")).hexdigest()
    data = dict(record=record, receipt=getattr(server, "marker", marker))
    if not chat:
        data["generation"] = generation
    handler.respond({"value": json.dumps(data) if record is not None else ""})


class ReportChecks:
    def test_reading_memory_does_not_count_as_report_output(self):
        self.db.records["memory"] = "todo private note"
        received = []

        def read_then_print(text=None):
            def exchange(peer):
                peer.connection.settimeout(5)
                peer.wfile.write(frame(verdict="passed", sha256=PIN) + frame(line="@hex\tmemory\ttodo"))
                received.append(peer.rfile.readline(1024))
                if text is not None:
                    peer.wfile.write(frame(line=text))
                peer.wfile.write(frame(done=True))
            return exchange

        read = 'let _note = hex::memory("todo");'
        job = dict(id="daily", title="Daily", cron="0 6 * * *", offset="0", script="fn run() { " + read + " }")
        for op in ("previewScript", "testScript", "createJob"):
            self.call(op, job, [read_then_print()], "Add output")
            self.assertNotIn("jobs/daily", self.db.records)
        # A previous installation can still reach the execution path.
        self.db.records["jobs/daily"] = json.dumps(dict(job, prompt="", next=0, executable=PIN))
        request = dict(id="daily", receipt="status")
        result = self.call("runJob", request, [read_then_print()])
        self.pins(PIN)
        self.assertEqual(json.loads(result), {"id": "daily", "ok": False})
        event = json.loads(self.db.records["jobs"])
        self.assertFalse(event["ok"])
        self.assertIn("Add output", event["result"])
        self.assertNotIn("private note", self.db.records["sessions/job-daily"])

        for text in (" \t ", "Ready"):
            script = 'fn run() { ' + read + ' println!("' + text + '"); }'
            output = self.call("previewScript", dict(script=script), [read_then_print(text)],
                               None if text.strip() else "Add output")
            if text.strip():
                self.assertEqual(json.loads(output), dict(proof=PIN, output="Ready"))
        self.assertEqual(received, [b"todo private note%0A\n"] * 6)
        self.assertFalse(self.db.requests)

    def test_local_report_rechecks_installation_result_and_executable(self):
        question = dict(id="minutes", input="Convert 8 hours to minutes", localOnly=True)
        replies = [answer(n * 60) for n in (8, 0, 0, 1, 23, 2**32 - 2, 2**32 - 1)]
        self.call("chat", question, replies)
        rows = [json.loads(row) for row in self.db.records["sessions/minutes"].splitlines()]
        card = json.loads(next(row["content"] for row in rows if row["role"] == "plan"))
        self.approve(card, replies)
        name = card["title"]
        installed_record = self.db.records["custom/" + name]
        self.check_chat_origin(name)
        job = dict(id="daily", prompt="", next=0, minutes="120", sourceKind="input",
                   executable=PIN, localTool=name)
        bound = dict(tool=name, proof=PIN, generation=VERSION, minutes="120", input="9", sourceKind="input")
        request = dict(id="daily", receipt="status")
        expected_messages = []

        def attempt(replies=(), message=None, plan=bound, public=job):
            self.db.records["jobs/daily"] = json.dumps(public)
            self.db.records["report-bound/daily"] = json.dumps(plan)
            result = json.loads(self.call("runJob", request, replies))
            self.pins(*([PIN] * len(replies)))
            self.assertEqual(result, {"id": "daily", "ok": message is None})
            row = json.loads(self.db.records["jobs"].splitlines()[-1])
            self.assertEqual(row["ok"], message is None)
            if message is None:
                self.assertEqual(row["result"], "540")
            else:
                self.assertIn(message, row["result"])
            self.assertNotIn("480", row["result"])
            expected_messages.append(dict(content=row["result"], role="assistant" if row["ok"] else "error",
                                          runId=row["runId"]))
            self.assertEqual(self.db.requests, [])

        attempt([answer(540)])
        # A run ID can contain the rejected number even when the report never did.
        with patch("receipts.peer.uuid4", return_value=UUID("48000000-0000-4000-8000-000000000001")):
            attempt([answer(480)], "did not match the requested rule")
        attempt([answer(540, "b" * 64)], "The verified program changed")
        attempt(message="expired or changed", plan=dict(bound, tool="hours_to_seconds"))
        attempt(message="expired or changed", public=dict(job, minutes="1"))
        attempt(message="approved tool changed", plan=dict(bound, generation="10" * 16))
        attempt(message="approved tool changed", plan=dict(bound, input="Convert 9 hours to seconds",
                sourceKind="question"), public=dict(job, sourceKind="question"))
        self.assertIn(PIN, installed_record)
        self.db.records["custom/" + name] = installed_record.replace(PIN, "b" * 64, 1)
        attempt(message="approved tool changed")
        self.db.records.pop("custom/" + name)
        attempt(message="approved tool changed")
        messages = [json.loads(line) for line in self.db.records["sessions/job-daily"].splitlines()]
        self.assertEqual(messages, expected_messages)

    def check_chat_origin(self, name):
        # A stale preview must stop before touching the runner. Even a
        # plausible replacement with the same executable has a new marker.
        receipt = sha256(VERSION.encode("ascii")).hexdigest()
        preview = dict(id=name, proof=PIN, input="Convert 9 hours to minutes",
                       sourceKind="question", minutes="60", receipt=receipt)
        for marker, reason in (("", "Invalid stored program identity"), ("b" * 64, "approved tool changed"),
                               ("xyz", "Invalid stored program identity"), (True, "expected text for receipt")):
            self.db.marker = marker
            try:
                self.call("previewRunReport", preview, error=reason)
            finally:
                del self.db.marker
        self.call("previewRunReport", dict(preview, proof="b" * 64), error="approved tool changed")
        self.call("previewRunReport", dict(preview, input="Convert 9 hours to seconds"),
                  error="approved tool changed")
        self.call("previewRunReport", preview, [answer(541)], error="did not match the requested rule")
        self.pins(PIN)

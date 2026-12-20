"""Inject inconsistent receipts and runner responses at a local report boundary."""

from hashlib import sha256
import json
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

        def attempt(replies=(), message=None, plan=bound, public=job):
            self.db.records["jobs/daily"] = json.dumps(public)
            self.db.records["report-bound/daily"] = json.dumps(plan)
            result = json.loads(self.call("runJob", request, replies))
            self.pins(*([PIN] * len(replies)))
            self.assertEqual(result, {"id": "daily", "ok": message is None})
            row = json.loads(self.db.records["jobs"].splitlines()[-1])
            self.assertEqual(row["ok"], message is None)
            self.assertIn(message or "540", row["result"])
            self.assertEqual(self.db.requests, [])

        attempt([answer(540)])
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
        self.assertNotIn("480", self.db.records["sessions/job-daily"])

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

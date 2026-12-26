"""Schedule validation and event conversions against offline peers."""

from hashlib import sha256
import json

from .report_checks import answer, PIN, VERSION


class CalendarChecks:
    def test_invalid_schedule_never_runs_the_script(self):
        job = dict(id="daily", title="Daily", cron="0 6 * * *", offset="0",
                   script='fn run() { println!("sample"); }')
        invalid = [
            (dict(cron="0 0 31 2 *"), "No run date"),
            (dict(cron="not cron"), "Cron requires five fields"),
            (dict(offset="841"), "Check the time zone"),
            (dict(offset="000000"), "Check the time zone"),
        ]
        for change, reason in invalid:
            with self.subTest(op="preview", change=change):
                self.call("cronPreview", {**job, **change}, error=reason)
            with self.subTest(op="create", change=change):
                self.call("createJob", {**job, **change}, error=reason)
                self.assertEqual(self.db.records, {})

        self.call("createJob", job, [answer("sample")])
        saved = json.loads(self.db.records["jobs/daily"])
        self.assertEqual(saved["executable"], PIN)
        self.db.records["snapshot/daily/0"] = "previous scan"
        before = self.db.records.copy()
        edit = dict(job, base=saved, script='fn run() { println!("updated"); }')
        for change, reason in invalid:
            with self.subTest(op="edit", change=change):
                self.call("editJob", {**edit, **change}, error=reason)
                self.assertEqual(self.db.records, before)

        self.call("editJob", dict(edit, offset="840"), [answer("updated", "b" * 64)])
        updated = json.loads(self.db.records["jobs/daily"])
        self.assertEqual(updated["offset"], "840")
        self.assertEqual(updated["executable"], "b" * 64)
        self.assertNotIn("snapshot/daily/0", self.db.records)

    def test_bad_offset_never_reaches_the_model(self):
        self.db.settings = json.dumps(dict(provider="local", model="fixture", steps="1", tools="list", token=""))
        self.db.answer = json.dumps(dict(title="Daily", cron="0 6 * * *",
                                         script='fn run() { println!("sample"); }'))
        for offset in ("-721", "000000", "UTC"):
            with self.subTest(offset=offset):
                self.call("plan", dict(input="Daily report", offset=offset), error="Check the time zone")
                self.assertEqual(len(self.db.requests), 0)
        draft = self.call("plan", dict(input="Daily report", offset="-720"), [answer("sample")])
        self.assertEqual(json.loads(draft)["proof"], PIN)
        self.assertEqual(len(self.db.requests), 1)

    def test_calendar_reconstructs_the_whole_interval_and_requires_the_live_pin(self):
        self.addCleanup(self.db.__dict__.pop, "generation", None)
        for index, (unit, scale) in enumerate((("weeks", 10080), ("days", 1440), ("hours", 60), ("minutes", 1))):
            name = unit + "_to_seconds"
            chat = dict(id=name, input="Convert 2 " + unit + " to seconds", localOnly=True)
            replies = [answer(n * scale * 60) for n in (2, 0, 0, 1, 23, 2**32 - 2, 2**32 - 1)]
            self.call("chat", chat, replies)
            rows = self.db.records["sessions/" + name].splitlines()
            plan = json.loads(next(row["content"] for row in map(json.loads, rows) if row["role"] == "plan"))
            self.approve(plan, replies)
            profile = json.loads(self.call("toolSource", dict(id=name, view="inspector")))
            self.assertEqual(profile["script"], plan["script"])
            calendar = profile["calendar"]
            self.assertEqual(calendar["unitMinutes"], scale)
            self.assertEqual(calendar["proof"], PIN)
            self.assertEqual(profile["receipt"], calendar["receipt"])
            operation = "previewEventMinutes"
            request = dict(id=name, proof=PIN, script=plan["script"], input=str(2 * scale),
                           unitMinutes=str(scale), receipt=calendar["receipt"])
            stale = "The executable changed"
            for bad in (dict(proof="b" * 64), dict(receipt="d" * 64), dict(script=plan["script"] + " "),
                        dict(unitMinutes="0"), dict(unitMinutes=str(scale + 1))):
                self.call(operation, {**request, **bad}, error=stale)
            for value in (["0", "01"] + ([str(scale - 1), str(scale + 1)] if scale > 1 else [])):
                self.call(operation, dict(request, input=value), error="whole number")
            for value in ("4294967296", "-1", "1.5", "1 ", "1\n"):
                self.call(operation, dict(request, input=value), error="whole number")
            for quantity in (1, 2, (2**32 - 1) // scale):
                minutes = scale * quantity
                observed = json.loads(self.call(operation, dict(request, input=str(minutes)), [answer(minutes * 60)]))
                self.assertEqual(observed, dict(output=str(minutes * 60), proof=PIN, operand=str(quantity)))
                self.pins(PIN)
            self.call(operation, request, [answer(1)], "did not match the requested rule")
            self.call(operation, request, [answer(scale * 120, "b" * 64)], "The verified program changed")
            self.db.generation = f"{index:032x}"
            self.call(operation, request, error=stale)
            self.pins()
        self.assertFalse(self.db.requests)

    def test_calendar_rejects_an_unrelated_tool_even_with_a_duration_name(self):
        name = "minutes_to_seconds"
        script = "fn transform(s: &str) -> String { s.to_string() }"
        self.db.records["custom/" + name] = "ratchet:tool:v2:" + PIN + ":\n" + script
        profile = json.loads(self.call("toolSource", dict(id=name, view="inspector")))
        receipt = sha256(VERSION.encode("ascii")).hexdigest()
        self.assertEqual(profile, {"script": script, "receipt": receipt})
        inspect = dict(id=name, script=script, view="inspector", input="80")
        stale = "The executable changed"
        for op in ("verifyTool", "previewTool"):
            self.call(op, inspect, error="missing field receipt")
            self.call(op, dict(inspect, receipt=7), error="expected text for receipt")
            self.call(op, dict(inspect, receipt=PIN), error=stale)
            self.call(op, dict(inspect, receipt=receipt, view="different"), error=stale)
            self.call(op, dict(inspect, receipt=receipt, script=script + " "), error="Tool changed")
        self.addCleanup(self.db.__dict__.pop, "generation", None)
        self.db.generation = "42" * 16
        for op in ("toolSource", "verifyTool", "previewTool"):
            self.call(op, dict(inspect, receipt=receipt), error=stale)
            self.pins()
        self.call("previewEventMinutes", dict(id=name, script=script, proof=PIN, receipt="a" * 64,
                  unitMinutes="1", input="80"), error="The executable changed")
        self.pins()

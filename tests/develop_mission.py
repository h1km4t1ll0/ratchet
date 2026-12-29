"""Exercise the development CLI with a disposable database and scripted Codex host."""

import json
import subprocess
import unittest
from concurrent.futures import ThreadPoolExecutor
from queue import Queue
from threading import Event

import codex_bridge
from background_tasks import EngineFixture, SETTINGS
from mission_workers import WorkerChecks
from mission_focused import FocusedChecks


PROMPT = "Review example.rt and propose a correction.\nKeep the café label."
PLAN = "1. Plan\n2. Read code [after 1]\n3. Check limits [after 1]\n4. Verify\n\nThe example is available."
CODE = "The code returns an off-by-one count."
LIMITS = "The specification requires exactly seven entries."
SOURCE = "fn count() -> usize { 6 }\n"
EDIT = dict(path="src/example.rt", old="{ 6 }", input="{ 7 }")
DRAFT = json.dumps(dict(title="Draft only", summary="Adjust the total.", edits=[EDIT]))
FIXED = json.dumps(dict(title="Fix the café count", summary="Return seven entries.", edits=[EDIT]),
                   ensure_ascii=False)
REVISE = "REVISE\nState the verified count explicitly."
PASS = "PASS\nThe code now matches the evidence."
SERIAL = PLAN.replace(" [after 1]", "")


def proposal(*edits):
    return json.dumps(dict(title="Fix the count", summary="Set the total to seven.", edits=edits),
                      ensure_ascii=False)


def anchor(edit, source):
    raw = source.encode()
    old = edit["old"].encode()
    start = raw.index(old)
    return dict(path=edit["path"], start=start, end=start + len(old), line=raw[:start].count(b"\n") + 1)


class DevelopMission(FocusedChecks, WorkerChecks, EngineFixture):
    def launch(self):
        # EngineFixture supplies the HTTP peer. Only the CLI owns the task.
        self.env["RATCHET_KEY"] = codex_bridge.KEY
        self.db.settings = dict(SETTINGS, codex="on", tools="list,read,search", steps="4",
                                token=codex_bridge.LOCAL_TOKEN)
        self.rows = self.db.records["test"]
        source = self.root / "workspace/src/example.rt"
        source.parent.mkdir(parents=True)
        source.write_text(SOURCE)
        self.source = source

    def tearDown(self):
        super().tearDown()
        self.assertEqual(self.db.requests, [], "The development CLI contacted another provider")
        self.assertEqual(self.source.read_text(), SOURCE)

    def pair(self):
        host = self.host = codex_bridge.CodexBridge()
        host.dual = True
        host.ready, host.closing = Event(), Event()
        host.polling, host.cancelled = [Event(), Event()], [Event(), Event()]
        host.requests, host.script = [], Queue()
        host.bridge = subprocess.Popen(
            ["/engine", "codex-bridge"], cwd=self.root, env=self.env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8")
        self.addCleanup(host.bridge.stdin.close)
        self.addCleanup(host.bridge.stdout.close)
        pool = ThreadPoolExecutor(max_workers=1)
        self.addCleanup(pool.shutdown)
        running = pool.submit(host.host)
        self.addCleanup(running.result, timeout=5)
        self.addCleanup(host.disconnect)
        self.assertTrue(host.ready.wait(8), "missing bridge handshake")
        self.assertFalse(running.done())

    def invoke(self, *, reject=False, request=None):
        if request is None:
            request = dict(prompt=PROMPT, checkEdits=1)
        result = subprocess.run(
            ["/engine", "develop-mission"], cwd=self.root, env=self.env,
            input=json.dumps(request, ensure_ascii=False) + "\n",
            capture_output=True, encoding="utf-8", timeout=20)
        if reject:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads(result.stdout)
        self.assertEqual(set(receipt), {"task", "reports", "sourceCheck"})
        if request.get("focused") == 1:
            self.assert_focused_receipt(receipt)
        else:
            self.assert_worker_receipt(receipt)
        return receipt

    def test_source_checks_cannot_be_omitted_or_disabled(self):
        self.pair()
        self.host.script.put((dict(ok=False), False))
        for fields in ({}, dict(checkEdits=0), dict(checkEdits="1"), dict(checkEdits=True),
                       dict(checkEdits=1, workerCalls=[0, 0, 0, 0, 0]),
                       dict(checkEdits=1, workerUsage=[dict(callsUsed=0, meteredCalls=0, reportedTokens=0)] * 5),
                       dict(checkEdits=1, sourceCheck={"repaired": False, "edits": []})):
            with self.subTest(fields=fields):
                self.invoke(request=dict(prompt=PROMPT, **fields), reject=True)
                self.assertEqual(self.host.requests, [])
                self.assertEqual(self.rows, {})

    def test_missing_bridge_cannot_start_a_task(self):
        self.invoke(reject=True)
        self.assertEqual(self.rows, {})

    def test_new_pairing_cannot_take_over_after_a_read_in_the_same_phase(self):
        observed, release = Event(), Event()

        class PauseObservation(dict):
            def __setitem__(records, key, value):
                super().__setitem__(key, value)
                if key != "sessions/mission" or observed.is_set():
                    return
                row = json.loads(value.splitlines()[-1])
                if row["role"] == "observation" and row["content"] == SOURCE:
                    observed.set()  # The peer saved the read but has not acknowledged it.
                    if not release.wait(12):
                        self.db.unexpected.append("observation acknowledgement timed out")

        self.rows = self.db.records["test"] = PauseObservation(self.rows)
        self.pair()
        original = self.host
        read = json.dumps(dict(tool="read", path="src/example.rt"))
        original.script.put((dict(ok=True, answer=read, tokens=17), False))
        with ThreadPoolExecutor(max_workers=1) as pool:
            mission = pool.submit(self.invoke, reject=True)
            try:
                self.assertTrue(observed.wait(8), "missing first read")
                self.assertEqual(len(original.requests), 1)
                self.assertEqual(json.loads(self.rows["task"])["callsUsed"], 1)
                original.disconnect()
                self.pair()
                # Let an incorrect dispatch fail promptly without a provider timeout.
                self.host.script.put((dict(ok=False), False))
                status = json.loads((self.root / ".ratchet/default-codexStatus").read_text())
                self.assertNotEqual(status["pair"], original.requests[0]["pair"])
            finally:
                release.set()
            mission.result(timeout=10)
        self.assertEqual(self.host.requests, [])
        task = json.loads(self.rows["task"])
        self.assertEqual((task["callsUsed"], task["meteredCalls"], task["reportedTokens"]), (1, 1, 17))
        self.assertEqual(task["workerCalls"], [1, 0, 0, 0, 0])
        self.assert_worker_usage(task)
        self.assertEqual(task["completed"], 0)

    def test_only_the_scoped_configuration_can_start(self):
        self.pair()
        original = self.db.settings
        for change in (dict(codex="off"), dict(tools="list,read,search,write"),
                       dict(tools="list,read"), dict(steps="5"), dict(steps="3")):
            with self.subTest(change=change):
                self.db.settings = dict(original, **change)
                self.invoke(reject=True)
                self.assertEqual(self.host.requests, [])
                self.assertEqual(self.rows, {})

    def test_existing_mission_chat_is_never_reused(self):
        self.pair()
        row = json.dumps(dict(role="assistant", content="Earlier report.", time=10)) + "\n"
        for key, value in (("titles/mission", "Already in use"), ("sessions/mission", row)):
            with self.subTest(key=key):
                self.rows[key] = value
                self.invoke(reject=True)
                self.assertEqual(self.host.requests, [])
                self.assertEqual(self.rows, {key: value})
                del self.rows[key]

    def script(self, verdict):
        self.pair()
        host = self.host

        def middle(frame):
            user = frame["messages"][-1]["content"]
            phase = 2 if "phase 2 of 4" in user else 3
            self.assertIn(f"phase {phase} of 4", user)
            self.assertIn("The example is available.", user)
            # Hold both slots open, then finish the sibling first. Only the
            # actual durable staging write can release the primary response.
            if not all(event.is_set() for event in host.polling):
                return None
            if phase == 2 and json.loads(self.rows["task"]).get("staged") != 3:
                return None
            return dict(ok=True, answer=CODE if phase == 2 else LIMITS, tokens=19 if phase == 2 else 23)

        read = json.dumps(dict(tool="read", path="src/example.rt"))
        for answer, tokens in ((read, 7), (PLAN, 11), (middle, None), (middle, None),
                               (DRAFT, 13), (REVISE, 17), (FIXED, 29), (verdict, 17)):
            if callable(answer):
                host.script.put((answer, True))
            else:
                host.script.put((dict(ok=True, answer=answer, tokens=tokens), False))

    def assert_reviewed(self):
        requests = self.host.requests
        self.assertEqual(len(requests), 8)
        self.assertEqual(len({frame["id"] for frame in requests}), 8)
        self.assertEqual({frame["slot"] for frame in requests[2:4]}, {0, 1})
        middle = [1 if "phase 2 of 4" in frame["messages"][-1]["content"] else 2 for frame in requests[2:4]]
        self.assertCountEqual(middle, [1, 2])
        self.assert_workers([0, 0, *middle, 3, 4, 3, 4],
                            measurements=[(2, 18), (1, 19), (1, 23), (2, 42), (2, 34)])
        for frame in requests[2:4]:
            self.assertNotIn(SOURCE.strip(), str(frame["messages"]))
            self.assertNotIn(CODE, str(frame["messages"]))
            self.assertNotIn(LIMITS, str(frame["messages"]))
        self.assertIn(SOURCE, requests[1]["messages"][-1]["content"])
        self.assertNotIn(codex_bridge.LOCAL_TOKEN, str(requests))
        self.assertNotIn(codex_bridge.KEY, str(requests))
        for frame in requests[4:]:
            system, user = frame["messages"]
            self.assertEqual((system["role"], user["role"]), ("system", "user"))
            for finding in (CODE, LIMITS):
                self.assertIn(finding, user["content"])
        for index, draft in ((5, DRAFT), (7, FIXED)):
            review, input_data = requests[index]["messages"]
            self.assertIn("independent reviewer", review["content"])
            self.assertIn(json.dumps(draft, ensure_ascii=False), input_data["content"])
        correction, feedback = requests[6]["messages"]
        self.assertIn("correct the draft", correction["content"])
        self.assertIn(REVISE.split("\n")[1], feedback["content"])
        self.assertNotIn("Draft only", str(requests[7]))
        rows = [json.loads(line) for line in self.rows["sessions/mission"].splitlines()]
        return [row["content"] for row in rows if row["role"] == "assistant"]

    def test_approved_repair_returns_ordered_raw_reports_and_public_task(self):
        self.script(PASS)
        receipt = self.invoke()
        self.assertEqual(self.assert_reviewed(), [PLAN, CODE, LIMITS, FIXED])
        self.assertEqual(receipt["reports"], [PLAN, CODE, LIMITS, FIXED])
        self.assert_source_check(receipt, False, anchor(EDIT, SOURCE))
        task = receipt["task"]
        for key, value in dict(id="mission", prompt=PROMPT, phases=4, completed=4, parallelism=2,
                               status="completed", reviewState="approved", repairs=1, callLimit=16,
                               callsUsed=8, meteredCalls=8, reportedTokens=136).items():
            self.assertEqual(task[key], value, key)
        for private in ("evidence", "reviewDraft", "attempt", "revision", "checkpoint", "active", "held",
                        "missionSource", "missionRepair"):
            self.assertNotIn(private, task)
        self.assertNotIn("Draft only", str(receipt))
        self.assertEqual(task["runId"], json.loads(self.rows["task"])["runId"])

        # A completed task alone must block the next invocation, even if its
        # chat has already disappeared. No model request may be dispatched.
        for key in ("titles/mission", "sessions/mission"):
            del self.rows[key]
        before = self.rows.copy()
        self.invoke(reject=True)
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.host.requests), 8)

    def test_second_rejection_publishes_neither_draft_nor_receipt(self):
        from develop_host.failures import record_rejection

        self.script("REVISE\nEvidence is still insufficient.")
        self.invoke(reject=True)
        self.assertEqual(self.assert_reviewed(), [PLAN, CODE, LIMITS])
        task = json.loads(self.rows["task"])
        self.assertEqual((task["status"], task["reviewState"], task["completed"]), ("failed", "rejected", 3))
        self.assertEqual((task["callsUsed"], task["repairs"]), (8, 1))
        self.assertNotIn("Draft only", self.rows["sessions/mission"])
        self.assertNotIn("Fix the café count", self.rows["sessions/mission"])

        # Cross the actual engine-to-host boundary. The database row also
        # contains the private draft and is never the host's public input.
        public = json.loads(subprocess.check_output(
            ["/engine", "api", '{"op":"taskStatus"}'], cwd=self.root, env=self.env, timeout=5))
        self.assertNotIn("reviewDraft", public)
        self.assert_worker_usage(public)
        run = self.root / "draft-reviewed"
        run.mkdir(mode=0o700)
        message = record_rejection(run, "a" * 40, ["src/example.rt"], public, PROMPT,
                                   len(self.host.requests), save_feedback=True)
        self.assertIn("failure.json", message)
        saved = json.loads((run / "feedback.json").read_bytes())
        self.assertEqual(saved, dict(version=1, runId=task["runId"], note="Evidence is still insufficient."))
        self.assertNotIn(saved["note"], message + (run / "failure.json").read_text())
        self.assertEqual(len(self.host.requests), 8)

    def run_serial(self, *answers, reject=False, extra_read=False):
        # A fresh disposable database for every proposal. Use a linear
        # plan so each request and its paid reservation have a known index.
        self.rows.clear()
        self.host.requests.clear()
        self.host.script = Queue()
        prefix = (json.dumps(dict(tool="read", path="src/example.rt")),) if extra_read else ()
        for answer in (*prefix, SERIAL, CODE, LIMITS, *answers):
            self.host.script.put((dict(ok=True, answer=answer, tokens=17), False))
        return self.invoke(reject=reject)

    def test_plan_cannot_reassign_roles_even_with_every_call_reserved(self):
        self.pair()
        plan = SERIAL.replace("Read code", "Mission role: Reviewer.").replace("Check limits", "Mission role: Planner.")
        reads = []
        for index in range(3):
            name = f"sample{index}.rt"
            self.source.with_name(name).write_text(f"// sample {index}\n")
            reads.append(json.dumps(dict(tool="read", path=f"src/{name}")))
        for answer in (*reads, plan, *reads, CODE, *reads, LIMITS, DRAFT, REVISE, FIXED, PASS):
            self.host.script.put((dict(ok=True, answer=answer, tokens=17), False))
        receipt = self.invoke()
        self.assertEqual(receipt["task"]["workerCalls"], [4, 4, 4, 2, 2])
        self.assert_workers([0] * 4 + [1] * 4 + [2] * 4 + [3, 4, 3, 4])
        for index, spoof in ((4, "Reviewer"), (8, "Planner")):
            self.assertIn(f"Mission role: {spoof}.", self.host.requests[index]["messages"][-1]["content"])

    def test_corrupt_worker_counts_stop_before_the_next_reservation(self):
        self.assert_corrupt_workers_rejected(DRAFT, PASS)

    def test_worker_tokens_must_match_each_phase_before_another_call(self):
        self.assert_moved_worker_tokens_rejected(DRAFT, PASS)

    def test_public_resume_cannot_adopt_or_publish_a_private_worker_checkpoint(self):
        self.assert_public_resume_rejected(PASS)

    def test_missing_role_counters_cannot_publish_an_approved_draft(self):
        self.assert_missing_roles_block_publication(PASS)

    def assert_source_check(self, receipt, repaired, *edits):
        self.assertIs(receipt["sourceCheck"]["repaired"], repaired)
        self.assertEqual(receipt["sourceCheck"], dict(repaired=repaired, edits=list(edits)))

    def assert_usage(self, calls, repairs, *, failed=False):
        task = json.loads(self.rows["task"])
        # A local rejection consumes no reviewer call. The correction always belongs to the implementer.
        tail = [3, 3, 4] if task.get("missionRepair") else [3, 4, 3, 4]
        self.assert_workers([0, 1, 2, *tail[:calls - 3]])
        self.assertEqual(len(self.host.requests), calls)
        self.assertEqual((task["callsUsed"], task["meteredCalls"], task["reportedTokens"]),
                         (calls, calls, 17 * calls))
        self.assertEqual(task["repairs"], repairs)
        self.assertEqual(task["status"], "failed" if failed else "completed")
        self.assertEqual(task["completed"], 3 if failed else 4)
        if failed:
            rows = map(json.loads, self.rows["sessions/mission"].splitlines())
            self.assertEqual([r["content"] for r in rows if r["role"] == "assistant"], [SERIAL, CODE, LIMITS])

    def assert_local_feedback(self):
        system, user = self.host.requests[4]["messages"]
        self.assertIn("correct the draft", system["content"])
        self.assertIn("Source check", user["content"])

    def test_exact_positions_and_review_context_come_from_original_sources(self):
        self.pair()
        # Keep the actual target outside a short opening excerpt. Report
        # offsets against the original UTF-8 bytes even for adjacent edits.
        source = ("// never send the entire prefix\n" + "// " + "λ" * 150 + "\n" +
                  'let label = "before_marker été ✓ after_marker";\n' +
                  "// " + "雪" * 150 + "\n// never send the entire suffix\n")
        file = self.source.with_name("label.rt")
        file.write_text(source)
        right = dict(path="src/label.rt", old=" ✓", input=" seven")
        left = dict(path="src/label.rt", old="été", input="café")
        patch = proposal(right, EDIT, left)
        receipt = self.run_serial(patch, PASS)
        self.assert_usage(5, 0)
        self.assert_source_check(receipt, False, anchor(right, source), anchor(EDIT, SOURCE), anchor(left, source))
        self.assertEqual(receipt["reports"], [SERIAL, CODE, LIMITS, patch])
        system, user = self.host.requests[4]["messages"]
        self.assertIn("independent reviewer", system["content"])
        self.assertIn("untrusted", system["content"].lower())
        for nearby in ("before_marker", "after_marker", "fn count()"):
            self.assertIn(nearby, user["content"])
            self.assertNotIn(nearby, system["content"])
            self.assertNotIn(nearby, str(receipt))
        self.assertNotIn("never send the entire", str(self.host.requests))
        self.assertEqual(file.read_text(), source)

    def test_a_missing_literal_spends_the_one_correction_before_an_independent_verdict(self):
        self.pair()
        missing = proposal(dict(EDIT, old="invented literal"))
        receipt = self.run_serial(missing, FIXED, PASS)
        self.assert_usage(6, 1)
        self.assert_local_feedback()
        self.assert_source_check(receipt, True, anchor(EDIT, SOURCE))
        self.assertEqual(receipt["reports"], [SERIAL, CODE, LIMITS, FIXED])
        system, user = self.host.requests[5]["messages"]
        self.assertIn("independent reviewer", system["content"])
        self.assertIn(json.dumps(FIXED, ensure_ascii=False), user["content"])
        self.assertIn("fn count()", user["content"])
        for surface in (system, user, receipt, self.rows["sessions/mission"]):
            self.assertNotIn("invented literal", str(surface))

    def test_an_objection_after_a_local_repair_cannot_grant_another_attempt(self):
        self.pair()
        self.run_serial(proposal(dict(EDIT, old="not present")), FIXED, REVISE, DRAFT, PASS, reject=True)
        self.assert_usage(6, 1, failed=True)
        self.assert_local_feedback()
        self.assertIn("independent reviewer", self.host.requests[-1]["messages"][0]["content"])

    def test_a_replacement_with_the_same_location_cannot_inherit_approval(self):
        swapped = Event()

        class WrongTranscript(self.db.RequestHandlerClass):
            def read_record(peer, rows, data):
                value = super().read_record(rows, data)
                if data["k"] == "sessions/mission" and value and json.loads(rows["task"])["status"] == "completed":
                    lines = value.splitlines()
                    report = json.loads(lines[-1])
                    report["content"] = proposal(dict(EDIT, input="{ 99 }"))
                    lines[-1] = json.dumps(report)
                    swapped.set()
                    return "\n".join(lines) + "\n"
                return value

        self.db.RequestHandlerClass = WrongTranscript
        self.pair()
        self.run_serial(DRAFT, PASS, reject=True)
        self.assertTrue(swapped.is_set())
        self.assert_usage(5, 0)
        self.assertRegex(json.loads(self.rows["task"])["missionSource"], r"^[0-9a-f]{64}$")

    def test_a_model_requested_correction_must_also_match_the_original(self):
        self.pair()
        # The proposed edit does not exist until applied. A second draft
        # cannot treat it as having changed the read-only files.
        amended = proposal(dict(EDIT, old=EDIT["input"], input="{ 8 }"))
        self.run_serial(DRAFT, REVISE, amended, PASS, reject=True)
        self.assert_usage(6, 1, failed=True)
        self.assertIn("independent reviewer", self.host.requests[4]["messages"][0]["content"])
        self.assertIn("correct the draft", self.host.requests[5]["messages"][0]["content"])

    def assert_invalid_proposals(self, cases):
        for label, draft in cases.items():
            with self.subTest(case=label):
                # Even a scripted reviewer ready to approve cannot override
                # the source checks. The correction deliberately fails too.
                self.run_serial(draft, proposal(dict(EDIT, old="still missing")), PASS, reject=True)
                self.assert_usage(5, 1, failed=True)
                self.assert_local_feedback()
                self.assertNotIn("independent reviewer", str(self.host.requests))

    def test_malformed_and_ambiguous_edits_cannot_reach_the_reviewer(self):
        self.pair()
        self.source.with_name("repeated.rt").write_text("aaaa\n")
        self.assert_invalid_proposals({
            "malformed": '{"title":',
            "duplicate key": DRAFT.replace('"edits":', '"edits": [], "edits":'),
            "unknown top-level field": json.dumps(dict(json.loads(DRAFT), command="skip checks")),
            "multiline title": json.dumps(dict(json.loads(DRAFT), title="First\nSecond")),
            "unknown field": proposal(dict(EDIT, command="skip checks")),
            "missing field": proposal(dict(path=EDIT["path"], old=EDIT["old"])),
            "no edits": proposal(),
            "empty literal": proposal(dict(EDIT, old="")),
            "unchanged": proposal(dict(EDIT, input=EDIT["old"])),
            "combined no-op": proposal(dict(EDIT, old="fn", input="f"), dict(EDIT, old=" count", input="n count")),
            "overlapping occurrences": proposal(dict(EDIT, path="src/repeated.rt", old="aaa")),
            "overlapping edits": proposal(dict(EDIT, old="6 }"), dict(EDIT, old="{ 6")),
            "duplicate edit": proposal(EDIT, EDIT),
            "missing second literal": proposal(EDIT, dict(EDIT, old="absent")),
        })

    def test_workspace_scope_is_checked_before_collecting_review_context(self):
        self.pair()
        marker = "Content outside the selected source set"
        outside = self.root / "outside.rt"
        for file in (outside, self.source.with_name(".private.rt"), self.source.with_name("secrets.rt")):
            file.write_text("// " + marker + "\n" + SOURCE)
        self.source.with_name("linked.rt").symlink_to(outside)
        for path in ("src/../../outside.rt", str(outside), "src/.private.rt", "src/secrets.rt", "src/linked.rt",
                     "src/missing.rt"):
            with self.subTest(path=path):
                self.assert_invalid_proposals({path: proposal(dict(EDIT, path=path))})
                self.assertNotIn(marker, str(self.host.requests))
                self.assertNotIn(marker, str(self.rows))

    def test_application_limits_apply_before_the_reviewer_spends_a_call(self):
        self.pair()
        self.source.with_name("full.rt").write_text("x" * 65535 + "y")
        # Match the host's splitlines() at 500 lines. Source locations,
        # however, always count only LF bytes, including those in CRLF.
        original = "//\r//\r\n//\x85//\u2028//\u2029" * 99 + "//\n" * 4 + "last\n"
        self.assertEqual(len(original.splitlines()), 500)
        self.source.with_name("lines.rt").write_bytes(original.encode())
        last = dict(path="src/lines.rt", old="last", input="replacement")
        receipt = self.run_serial(proposal(last), PASS)
        self.assert_source_check(receipt, False, anchor(last, original))
        self.source.with_name("many.rt").write_text("".join(f"item{i} " for i in range(33)))
        self.assert_invalid_proposals({
            "more than 64 KiB": proposal(dict(path="src/full.rt", old="y", input="✓")),
            "more than 500 lines": proposal(dict(last, input="one\ntwo")),
            "more than 32 literal edits": proposal(*(dict(path="src/many.rt", old=f"item{i} ", input=f"x{i} ")
                                                      for i in range(33))),
        })


if __name__ == "__main__":
    unittest.main()

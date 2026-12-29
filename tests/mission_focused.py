"""One private phase, two tool-free roles and one shared correction."""

import json
from queue import Queue

PROMPT = "Fix the count.\nsrc/example.rt\nfn count() -> usize { 6 }\n"
REQUEST = dict(prompt=PROMPT, checkEdits=1, focused=1)
PATCH = dict(path="src/example.rt", old="{ 6 }", input="{ 7 }")
ANSWER = json.dumps(dict(title="Fix count", summary="Return seven.", edits=[PATCH]))
BAD = ANSWER.replace("{ 6 }", "{ 0 }")
PASS = "PASS\nThe new count matches."
REVISE = "REVISE\nClarify the summary."


class FocusedChecks:
    def assert_focused_receipt(self, receipt):
        task = receipt["task"]
        self.assertEqual((task["id"], task["phases"], task["completed"]), ("mission", 1, 1))
        self.assertEqual((task["status"], task["reviewState"]), ("completed", "approved"))
        self.assertEqual((task["parallelism"], task["callLimit"]), (1, 4))
        self.assertEqual(task["dependencies"], [[]])
        self.assertNotIn("outline", task)
        self.assertNotIn("evidence", task)
        self.assertNotIn("reviewDraft", task)
        self.assertEqual(receipt["reports"], [ANSWER])
        self.assertEqual(receipt["sourceCheck"]["edits"], [
            dict(path=PATCH["path"], line=1, start=20, end=25)])
        calls = len(self.host.requests)
        self.assertEqual(task["phaseUsage"], [dict(callsUsed=calls, meteredCalls=calls, reportedTokens=calls * 17)])
        self.assertEqual(task["reportedTokens"], calls * 17)
        self.assertEqual(task["workerCalls"], json.loads(self.rows["task"])["workerCalls"])
        messages = [json.loads(row) for row in self.rows["sessions/mission"].splitlines()]
        self.assertEqual([msg["role"] for msg in messages], ["user", "assistant"])
        self.assertEqual(messages[0]["content"], "Phase 1 of 1")
        self.assertEqual(messages[1]["content"], ANSWER)

    def focused_run(self, *answers, reject=False):
        self.rows.clear()
        self.host.requests.clear()
        self.host.script = Queue()
        for answer in answers:
            self.host.script.put((dict(ok=True, answer=answer, tokens=17), False))
        return self.invoke(request=REQUEST, reject=reject)

    def test_focused_keeps_source_match_and_independent_review(self):
        self.pair()
        for values, roles, local in (
            ((ANSWER, PASS), [3, 4], False),
            ((BAD, ANSWER, PASS), [3, 3, 4], True),
            ((ANSWER.replace("Return seven.", "Edit."), REVISE, ANSWER, PASS), [3, 4, 3, 4], False),
        ):
            with self.subTest(roles=roles):
                receipt = self.focused_run(*values)
                self.assert_workers(roles)
                self.assertEqual(receipt["sourceCheck"]["repaired"], local)
                for frame in self.host.requests:
                    system, message = frame["messages"]
                    self.assertIn("Tools are unavailable", system["content"])
                    self.assertIn("fn count()", message["content"])
                    self.assertNotIn("Phase 1 findings", message["content"])
                verdict = self.host.requests[-1]["messages"]
                self.assertIn("independent reviewer", verdict[0]["content"])
                self.assertIn("Source matches", verdict[1]["content"])
                self.assertNotIn("Clarify the summary.", verdict[1]["content"])
                self.assertNotIn("Edit.", verdict[1]["content"])

    def test_focused_checks_profile_before_review(self):
        class DamagedCheckpoint(self.db.RequestHandlerClass):
            def task_write(peer, rows, data):
                result = super().task_write(rows, data)
                task = json.loads(rows["task"])
                if result == "saved" and task["reviewState"] == "checking" and not task["active"]:
                    if replacement is None:
                        del task[field]
                    else:
                        task[field] = replacement
                    rows["task"] = json.dumps(task)
                return result

        self.pair()
        self.db.RequestHandlerClass = DamagedCheckpoint
        for field, replacement in (("workerCalls", [1, 0, 0, 0, 0]), ("workerCalls", [0, 0, 0, 0, 1]),
                                   ("workerCalls", None), ("phaseUsage", None), ("callLimit", 3),
                                   ("parallelism", 2), ("outline", ["Research"]), ("phases", 4)):
            with self.subTest(field=field, replacement=replacement):
                self.focused_run(ANSWER, PASS, reject=True)
                self.assertEqual(len(self.host.requests), 1)
                self.assertNotIn("sessions/mission", self.rows)

    def test_focused_refuses_a_second_correction(self):
        self.pair()
        for answers, roles in (
            ((BAD, BAD.replace("{ 0 }", "{ 5 }")), [3, 3]),
            ((ANSWER, REVISE, ANSWER), [3, 4, 3]),
            ((BAD, ANSWER, REVISE), [3, 3, 4]),
            ((ANSWER.replace("Return seven.", "Edit."), REVISE, ANSWER, REVISE), [3, 4, 3, 4]),
        ):
            with self.subTest(roles=roles):
                self.focused_run(*answers, reject=True)
                self.assert_workers(roles)
                self.assertNotIn("sessions/mission", self.rows)

    def test_focused_cannot_be_chosen_by_a_prompt_or_malformed_envelope(self):
        self.pair()
        for invalid in [dict(REQUEST, checkEdits=0), dict(REQUEST, role="Reviewer"),
                        *(dict(REQUEST, focused=flag) for flag in (0, 2, "1", True, False, None))]:
            self.invoke(request=invalid, reject=True)
            self.assertEqual(self.host.requests, [])
            self.assertEqual(self.rows, {})

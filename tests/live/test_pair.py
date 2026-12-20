"""Replayed fixtures test the grader, never count as live model runs."""

import json
from hashlib import sha256
from pathlib import Path
import tempfile
import unittest

from after_timeout import partial
from booking import CHAT, PROMPT, change, inputs, reply
from cases import seed
from evidence import reference_trace
from pair_client import evidence, history
from pair_score import evaluate


def result(repeat):
    hashes = {k: sha256(v.encode()).hexdigest() for k, v in inputs(repeat).items()}
    tool = "run_tool" if repeat else "preview_tool"
    return {
        "case": "booking", "changed": repeat, "chat": CHAT, "history_checked": repeat,
        "text": "24 hours" if repeat else "312 hours", "completed": True, "answered": True,
        "exact_reply_ok": True, "seconds": 0.1, "trace_ok": True, "actions": ["read", tool],
        "trace": [{"tool": "read", "path": "booking.txt", "success": True},
                  {"tool": tool, "path": None, "success": True}],
        "snapshot": {"inputs_sha256": hashes, "files_sha256": hashes, "changes": {}}, "ok": True,
        "binding": {"tool": "convert", "proof": "a" * 64, "value": "1" if repeat else "13",
                    "output": "24" if repeat else "312"},
        "approved": not repeat, "approval_seconds": None if repeat else 0.2,
        "installed_before": repeat, "generation_sha256": "c" * 64,
    }


def score(row):
    return "SCORE " + json.dumps(row)


class Paired(unittest.TestCase):
    def setUp(self):
        self.first = result(False)
        self.second = result(True)
        self.start = ["PAIR ratchet booking", "PHASE first", 'MODEL {"bytes":10,"tools":1}']

    def lines(self, *extra):
        return [*self.start, score(self.first), "RESTART offline", "PHASE offline", *extra, score(self.second)]

    def test_both_answers_and_real_reuse_are_separate_grades(self):
        ok = evaluate(self.lines())
        self.assertTrue(ok["offline_success"])
        self.assertTrue(ok["verified_reuse"])
        self.assertEqual(ok["first"]["model_requests"], 1)
        self.assertEqual(ok["repeat"]["model_requests"], 0)
        self.first.update(approved=False, approval_seconds=None, generation_sha256=None)
        self.assertFalse(evaluate(self.lines())["verified_reuse"])

    def test_installed_run_must_echo_this_turns_installation_receipt(self):
        item = self.second["binding"]
        marker = self.second["generation_sha256"]
        current = {item["tool"]: marker}
        run = dict(tool="run_tool", path=item["tool"], proof=item["proof"], receipt=marker)
        read = dict(tool="read", path="booking.txt", quantity=True)
        rows = [
            {"role": "user", "content": PROMPT, "local": True},
            {"role": "action", "content": json.dumps(read)},
            {"role": "observation", "content": item["value"]},
            {"role": "action", "content": json.dumps(run)},
            {"role": "observation", "content": item["output"]},
            {"role": "assistant", "content": "24 hours"},
        ]
        self.assertEqual(evidence(rows, True, current), (dict(item, receipt=marker), None))
        for installed in (None, {}, {"unrelated": marker}, {item["tool"]: "f" * 64}):
            self.assertIsNone(evidence(rows, True, installed))
        for value in (None, 7, [marker], "", "f" * 64, item["proof"], marker.upper()):
            rows[3]["content"] = json.dumps(dict(run, receipt=value))
            self.assertIsNone(evidence(rows, True, current))
        rows[3]["content"] = '{"receipt":"other",' + json.dumps(run)[1:]
        self.assertIsNone(evidence(rows, True, current))
        del run["receipt"]
        rows[3]["content"] = json.dumps(run)
        self.assertIsNone(evidence(rows, True, current))

    def test_current_replay_checks_marker_and_keeps_old_claims_separate(self):
        self.assertNotIn("receipt_matches_installation", evaluate(self.lines()))
        self.start[0] = "PAIR ratchet booking/2"
        with self.assertRaises(ValueError):
            evaluate(self.lines())
        for marker in (None, "d" * 64, [], 0, "C" * 64):
            self.second["binding"]["receipt"] = marker
            with self.assertRaises(ValueError):
                evaluate(self.lines())
        self.second["binding"]["receipt"] = self.second["generation_sha256"]
        current = evaluate(self.lines())
        self.assertTrue(current["receipt_matches_installation"])
        self.assertTrue(current["verified_reuse"])
        self.second.update(installed_before=False, generation_sha256=None, binding=None)
        absent = evaluate(self.lines())
        self.assertTrue(absent["offline_success"])
        self.assertFalse(absent["verified_reuse"])
        self.assertFalse(absent["receipt_matches_installation"])
        expired = evaluate([*self.lines()[:-1], 'TIMEOUT {"limit_seconds":180}'])
        self.assertNotIn("receipt_matches_installation", expired)
        self.assertNotIn("verified_reuse", expired)

    def test_wrong_name_proof_or_installation_never_earns_reuse(self):
        for key, value in (("proof", "b" * 64), ("tool", "other")):
            self.second = result(True)
            self.second["binding"][key] = value
            self.assertFalse(evaluate(self.lines())["verified_reuse"])
        self.second = dict(result(True), generation_sha256="d" * 64)
        self.assertFalse(evaluate(self.lines())["verified_reuse"])

    def test_guess_stale_answer_and_changed_workspace(self):
        self.second.update(actions=[], trace=[], trace_ok=False, binding=None,
                           generation_sha256=None, installed_before=False)
        self.assertFalse(evaluate(self.lines())["offline_success"])
        self.second.update(text=self.first["text"], exact_reply_ok=False)
        self.assertTrue(evaluate(self.lines())["repeat"]["wrong_answer"])
        self.first.update(snapshot=None, ok=False)
        skipped = evaluate([*self.start, score(self.first), "SKIP fixture_update"])
        self.assertNotIn("repeat", skipped)
        with self.assertRaises(ValueError):
            evaluate(self.lines())

    def test_uncertain_or_inconsistent_evidence_is_not_a_score(self):
        for fields in ({"history_checked": False}, {"chat": "other"}, {"approved": True},
                       {"trace": self.first["trace"]}, {"seconds": -1},
                       {"generation_sha256": None}, {"changed": False},
                       {"snapshot": self.first["snapshot"]}):
            self.second = dict(result(True), **fields)
            with self.assertRaises(ValueError):
                evaluate(self.lines())
        for fields in ({"output": "312"}, {"value": "13"}, {"proof": "unknown"}):
            self.second = result(True)
            self.second["binding"].update(fields)
            with self.assertRaises(ValueError):
                evaluate(self.lines())

    def test_offline_attempt_even_on_discovery_fails_request_free_grade(self):
        res = evaluate(self.lines('BLOCKED {"post":false}', 'BLOCKED {"post":true}'))
        self.assertFalse(res["offline_success"])
        self.assertFalse(res["verified_reuse"])
        self.assertEqual(res["repeat"]["blocked"], 2)
        for lines in (self.lines('MODEL {"bytes":1,"tools":0}'), self.lines('BLOCKED {"post":1}'),
                      self.lines()[:-1], self.lines() + [score(self.second)],
                      self.lines('BLOCKED {"post":true,"post":false}')):
            with self.assertRaises(ValueError):
                evaluate(lines)

    def test_wall_timeout_does_not_grade_or_drop_attempts(self):
        early = evaluate([*self.start, 'TIMEOUT {"limit_seconds":1800}', "SKIP first_timeout"])
        self.assertEqual(early["unattempted"], "first_timeout")
        self.assertNotIn("answered", early["first"])
        late = evaluate(self.lines('BLOCKED {"post":true}')[:-1] + [
            "PARTIAL null", 'TIMEOUT {"limit_seconds":180}'])
        self.assertEqual(late["repeat"]["blocked"], 1)
        self.assertEqual(late["repeat"]["status"], "timeout")
        self.assertNotIn("offline_success", late)

    def test_reference_must_replace_process_keeping_chat_and_scope(self):
        self.start[0] = "PAIR reference booking"
        for index, row in enumerate((self.first, self.second), 1):
            row.update(chat=1, task=f"bench{index}", process=10 + index, reason=None,
                       trace=row["trace"][:1], actions={"read": 1})
        direct = evaluate(self.lines())
        self.assertIsNone(direct["verified_reuse"])
        self.assertTrue(direct["offline_success"])
        for fields in ({"process": 11}, {"task": "bench1"}, {"chat": True}):
            previous = self.second
            self.second = dict(previous, **fields)
            with self.assertRaises(ValueError):
                evaluate(self.lines())
            self.second = previous

    def test_only_settled_calls_for_current_task_are_eligible(self):
        with tempfile.TemporaryDirectory() as root:
            log = Path(root) / "tools.jsonl"
            log.write_text(json.dumps({"task_id": "bench1", "type": "tool_call", "tool": "read_file",
                                       "args": {"path": "booking.txt"}, "is_error": False}))
            self.assertEqual(len(reference_trace("booking", log)), 1)
            self.assertEqual(reference_trace("booking", log, "bench2"), [])

    def test_reply_boundaries_and_exact_file_bytes(self):
        for answer in ("24h", "1 day = 24 hours", "24 HOURS."):
            self.assertTrue(reply(answer, True))
        for answer in ("24", "312 hours", "2 days = 24 hours", "24.0 hours", "24 hours or more"):
            self.assertFalse(reply(answer, True))
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            seed(path, False, "booking")
            change(path)
            self.assertEqual((path / "booking.txt").read_bytes(), b"1\r\n")
            self.assertEqual((path / "archive.txt").read_bytes(), b"19\n")
            with self.assertRaises(ValueError):
                change(path)

    def test_only_an_adjacent_preview_of_the_actual_input_can_be_approved(self):
        plan = dict(kind="tool", title="convert", sample="312", example="13", local=True, proof="a" * 64,
                    outputCheck="input", token="tool-123", script="synthetic source")
        rows = [
            {"role": "user", "content": PROMPT, "local": True},
            {"role": "action", "content": '{"tool":"read","path":"booking.txt","quantity":true}'},
            {"role": "observation", "content": "13"},
            {"role": "action", "content": '{"tool":"preview_tool","path":"convert"}'},
            {"role": "observation", "content": "312"},
            {"role": "plan", "content": json.dumps(plan)},
            {"role": "assistant", "content": "312 hours"},
        ]
        binding, token = evidence(rows, False)
        self.assertEqual(binding, self.first["binding"])
        self.assertEqual(token, plan["token"])
        self.assertNotIn(token, json.dumps(binding))
        for marker in (False, 1, None):
            self.assertIsNone(evidence([dict(rows[0], local=marker), *rows[1:]], False))
        self.assertIsNone(evidence(rows, True))
        self.assertIsNone(evidence(rows[:2] + [rows[-1]] + rows[2:], False))
        self.assertNotEqual(history(rows), history(rows[:-1]))
        for key in ("token", "proof", "script", "outputCheck", "sample", "local"):
            rows[-2]["content"] = '{"' + key + '":null,' + json.dumps(plan)[1:]
            self.assertIsNone(evidence(rows, False))
            rows[-2]["content"] = json.dumps({k: v for k, v in plan.items() if k != key})
            self.assertIsNone(evidence(rows, False))
        for malformed in ("null", "[]", "{}", "{"):
            rows[-2]["content"] = malformed
            self.assertIsNone(evidence(rows, False))
        for fields in ({"title": "other"}, {"sample": "wrong"}, {"local": 1}, {"example": "19"},
                       {"token": 10}, {"token": "job-12"}, {"token": "tool-7 "},
                       {"script": []}, {"script": "  "}, {"outputCheck": "report"}):
            rows[-2]["content"] = json.dumps(dict(plan, **fields))
            self.assertIsNone(evidence(rows, False))

    def test_expired_repeat_preserves_only_its_own_workspace_and_calls(self):
        with tempfile.TemporaryDirectory() as root:
            data = Path(root)
            log = data / "logs" / "tools.jsonl"
            log.parent.mkdir()
            for task, changed in (("bench1", False), ("bench2", True)):
                drive = data / "task_drives" / task
                drive.mkdir(parents=True)
                seed(drive, changed, "booking")
            read = {"task_id": "bench1", "type": "tool_call", "tool": "read_file",
                    "args": {"path": "booking.txt"}, "is_error": False}
            log.write_text(json.dumps(read) + "\n")
            stale = partial("booking", True, data)
            self.assertEqual(stale["trace"], [])
            self.assertFalse(stale["trace_ok"])
            self.assertEqual(stale["snapshot"], self.second["snapshot"])
            with log.open("a") as out:
                print(json.dumps(dict(read, task_id="bench2")), file=out)
            current = partial("booking", True, data)
            self.assertTrue(current["trace_ok"])
            self.assertEqual(len(current["trace"]), 1)
            self.assertEqual(partial("booking", False, data)["snapshot"], self.first["snapshot"])
            with log.open("a") as out:
                out.write('{"task_id":')
            broken = partial("booking", True, data)
            self.assertIsNone(broken["trace"])
            self.assertIsNone(broken["trace_ok"])
            self.assertEqual(broken["snapshot"], self.second["snapshot"])

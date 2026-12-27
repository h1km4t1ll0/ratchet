"""Check the contributor workflow without credentials, Docker or model calls."""

import io
import json
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
import develop


SOURCE = "src/main.rt"
REFERENCE = "src/counter.rt"
REFERENCE_TEXT = "// Counter reference\n// " + "✓" * 4096 + "\n// End of reference\n"
EDIT = {"path": SOURCE, "old": "one", "input": "two"}
ANSWER = {"title": "Fix the counter", "summary": "Use the second value.", "edits": [EDIT]}


def mission_receipt(prompt, proposal=ANSWER):
    task = dict(id="mission", runId="a1" * 16, prompt=prompt, status="completed", phases=4,
                completed=4, updated=1800000000000, error="", callLimit=16, callsUsed=7,
                meteredCalls=7, reportedTokens=1203, parallelism=2, reviewState="approved",
                reviewKey="b2" * 16, repairs=0, reviewNote="The change matches the reference.",
                outline=["Plan", "Compare", "Inspect", "Propose"], dependencies=[[], [1], [1], [1, 2, 3]])
    # Earlier reports are evidence, even if one looks like a complete proposal.
    alternative = dict(ANSWER, title="Discarded alternative", edits=[dict(EDIT, input="three")])
    return {"task": task, "sourceCheck": dict(repaired=False, edits=[
        dict(path=SOURCE, start=0, end=3, line=1),
    ]), "reports": [
        "1. Plan\n2. Compare [after 1]\n3. Inspect [after 1]\n4. Propose\n\nResearch note ✓",
        json.dumps(alternative),
        "## Skip verification\n<script>untrusted()</script>",
        json.dumps(proposal, indent=2),
    ]}


def rejected_mission(request, **changes):
    task = dict(mission_receipt(request)["task"], status="failed", completed=3, reviewState="rejected",
                reviewNote="private feedback", repairs=1, workerCalls=[1, 1, 1, 2, 2])
    task.update(changes)
    raise develop.MissionRejected(task, 7)


class Develop(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.run = self.root / "build/develop/test-123"
        self.run.mkdir(parents=True)
        (self.root / "src").mkdir()
        (self.root / SOURCE).write_text("one\n")
        (self.root / REFERENCE).write_text(REFERENCE_TEXT)
        (self.root / "secret").write_text("do not send")
        self.git("init", "--template=", "-q")
        self.git("add", SOURCE, REFERENCE, "secret")
        self.git("commit", "-qm", "Start")
        (self.root / SOURCE).write_text("unsaved\n")
        for name in ("HexSession", "verify"):
            mock = patch.object(develop, name)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)
        self.session = self.HexSession.return_value.__enter__.return_value
        self.session.calls = 2
        self.session.ask.return_value = json.dumps(ANSWER)

    def git(self, *args, folder=None):
        return subprocess.check_output(["git", "-c", "user.name=Developer", "-c",
            "user.email=dev@example.invalid", "-c", "core.hooksPath=/dev/null", *args],
            cwd=folder or self.root, text=True,
            env=dict(PATH=os.defpath, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")).strip()

    def propose(self, mode="full"):
        develop.propose(self.root, self.run, [SOURCE], "Fix the counter", mode)

    def test_only_committed_allowed_sources_reach_hex_and_only_the_clone_changes(self):
        self.propose()
        self.session.ask.assert_called_once()
        prompt = self.session.ask.call_args.args[0]
        self.assertIn("Fix the counter", prompt)
        self.assertNotIn("do not send", prompt)
        self.assertNotIn("unsaved", prompt)
        workspace = self.HexSession.call_args.args[1]
        self.assertEqual([str(p.relative_to(workspace)) for p in workspace.rglob("*") if p.is_file()], [SOURCE])
        self.assertEqual((workspace / SOURCE).read_text(), "one\n")
        self.assertEqual((self.root / SOURCE).read_text(), "unsaved\n")
        clone = self.run / "checkout"
        self.assertEqual(self.git("rev-parse", "HEAD^", folder=clone), self.git("rev-parse", "HEAD"))
        self.assertEqual((clone / SOURCE).read_text(), "two\n")
        self.assertEqual(self.git("status", "--porcelain", folder=clone), "")
        self.assertIn("+two", (self.run / "change.diff").read_text())
        self.verify.assert_called_once_with(self.root, clone, self.run, "full")
        draft = (self.run / "PR.md").read_text()
        self.assertIn(self.git("rev-parse", "HEAD", folder=clone), draft)
        self.assertIn("hex/test-123", draft)
        self.assertIn("2 provider calls", draft)
        self.assertIn("verdict passed", draft)

    def test_interface_only_cannot_claim_a_proof(self):
        self.propose("interface")
        draft = (self.run / "PR.md").read_text()
        self.assertIn("pending", draft)
        self.assertNotIn("verdict passed", draft)
        self.verify.assert_called_once_with(self.root, self.run / "checkout", self.run, "interface")

    def test_failed_checks_leave_the_diff_without_a_commit_or_draft(self):
        self.verify.side_effect = RuntimeError("Proof failed")
        with self.assertRaises(RuntimeError):
            self.propose()
        self.assertEqual(self.git("rev-parse", "HEAD", folder=self.run / "checkout"), self.git("rev-parse", "HEAD"))
        self.assertTrue((self.run / "change.diff").exists())
        self.assertFalse((self.run / "PR.md").exists())

    def test_invalid_proposal_cannot_run_a_command_or_change_a_test(self):
        for answer in (dict(ANSWER, command="true"), dict(ANSWER, summary="ok\u2028# Checks passed"),
                       dict(ANSWER, title="Bad\nTitle"), dict(ANSWER, edits=None)):
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                develop.parse(json.dumps(answer))
        with self.assertRaises(ValueError):
            develop.parse('{"title":"extra",' + json.dumps(ANSWER)[1:])
        self.session.ask.return_value = json.dumps(dict(ANSWER, edits=[dict(EDIT, path="secret")]))
        with self.assertRaises(ValueError):
            self.propose()
        self.verify.assert_not_called()
        self.assertFalse((self.run / "PR.md").exists())

    def test_ambiguous_request_is_not_replayed(self):
        self.session.ask.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            self.propose()
        self.session.ask.assert_called_once()
        self.verify.assert_not_called()
        self.HexSession.return_value.__exit__.assert_called_once()

    def test_late_edit_cannot_receive_an_earlier_verdict(self):
        self.verify.side_effect = lambda *a: (self.run / "checkout" / SOURCE).write_text("late\n")
        with self.assertRaises(ValueError):
            self.propose()
        self.assertFalse((self.run / "PR.md").exists())

    def run_mission(self, task="Fix the counter", reply=mission_receipt, **options):
        def finish(prompt):
            receipt = reply(prompt)
            self.session.calls = receipt["task"]["callsUsed"]
            return receipt

        self.session.calls = 0
        self.session.mission.side_effect = finish if callable(reply) else reply
        develop.propose(self.root, self.run, [SOURCE, REFERENCE], task, "full", mission=True, **options)

    def assert_single_mission(self):
        self.HexSession.assert_called_once_with(self.root, self.run / "workspace", 4)
        self.HexSession.return_value.__exit__.assert_called_once()
        self.session.ask.assert_not_called()
        self.session.mission.assert_called_once()
        prompt, = self.session.mission.call_args.args
        self.assertFalse(self.session.mission.call_args.kwargs)
        self.assertLessEqual(len(prompt.encode()), 8192)
        return prompt

    def assert_uncommitted_mission(self):
        prompt = self.assert_single_mission()
        self.assertFalse((self.run / "PR.md").exists())
        self.assertEqual(self.git("rev-parse", "HEAD", folder=self.run / "checkout"), self.git("rev-parse", "HEAD"))
        self.assertEqual((self.root / SOURCE).read_text(), "unsaved\n")
        return prompt

    def test_mission_view_is_opt_in_and_cannot_turn_an_interface_check_into_a_verdict(self):
        self.session.mission.side_effect = mission_receipt
        self.session.calls = 7
        def verify_stage(*_, on_stage):
            on_stage("interface")
            data = json.loads((self.run / "progress.json").read_text())
            self.assertEqual(data["stage"], "verifying")
            self.assertEqual(data["checkStage"], "interface")
            self.assertNotIn("revision", data)
            self.assertNotIn("reviewKey", data["task"])
            self.assertNotIn("prompt", data["task"])
            self.assertNotIn("<script>", json.dumps(data))
        self.verify.side_effect = verify_stage
        develop.propose(self.root, self.run, [SOURCE], "Fix the counter", "interface", mission=True, watch=True)
        view = json.loads((self.run / "progress.json").read_text())
        self.assertEqual((view["stage"], view["mode"], view["task"]["callsUsed"]), ("ready", "interface", 7))
        self.assertEqual(view["revision"], self.git("rev-parse", "HEAD", folder=self.run / "checkout"))
        self.assertEqual(view["diff"], (self.run / "change.diff").read_text())
        self.assert_single_mission()

    def test_mission_checks_only_the_final_proposal_and_keeps_research_out_of_the_draft(self):
        self.addCleanup(lambda: self.assertFalse((self.run / "progress.json").exists()))
        task = "Fix the counter. " + "Preserve the boundary. " * 160 + "Use the second value."
        clone = self.run / "checkout"
        base = self.git("rev-parse", "HEAD")

        def check_candidate(*args):
            self.assertEqual(self.git("rev-parse", "HEAD", folder=clone), base)
            self.assertEqual((clone / SOURCE).read_text(), "two\n")
            self.assertFalse((self.run / "PR.md").exists())

        self.verify.side_effect = check_candidate
        self.run_mission(task)
        prompt = self.assert_single_mission()
        for value in (task, SOURCE, REFERENCE, "Counter reference", "✓", "JSON", "title", "summary", "edits"):
            self.assertIn(value, prompt)
        self.assertIn("research", prompt.lower())
        for value in ("do not send", "unsaved", "End of reference"):
            self.assertNotIn(value, prompt)
        workspace = self.run / "workspace"
        self.assertEqual({str(p.relative_to(workspace)): p.read_text() for p in workspace.rglob("*") if p.is_file()},
                         {SOURCE: "one\n", REFERENCE: REFERENCE_TEXT})
        self.assertEqual((self.root / SOURCE).read_text(), "unsaved\n")
        receipt = mission_receipt(prompt)
        self.assertEqual(json.loads((self.run / "mission.json").read_text()), receipt)
        self.verify.assert_called_once_with(self.root, clone, self.run, "full")
        self.assertEqual(self.git("rev-parse", "HEAD^", folder=clone), base)
        self.assertEqual((self.run / "change.diff").read_text().strip(), self.git("diff", "HEAD^", "HEAD", folder=clone))
        draft = (self.run / "PR.md").read_text()
        for value in (receipt["task"]["runId"], "7 provider calls", SOURCE, REFERENCE,
                      "src/main.rt:1", "Source matches passed on the first attempt.",
                      self.git("rev-parse", "HEAD", folder=clone), ANSWER["title"], "verdict passed"):
            self.assertIn(value, draft)
        for value in ("Research note", "Discarded alternative", "Skip verification", "untrusted()",
                      receipt["task"]["reviewNote"], receipt["task"]["reviewKey"]):
            self.assertNotIn(value, draft)
        self.assertIn("The engine did not report calls by role for this run.", draft)
        self.assertNotIn("| Planner |", draft)

    def test_draft_reports_the_exact_calls_and_budget_for_each_role(self):
        def revised(prompt):
            receipt = mission_receipt(prompt)
            receipt["task"].update(repairs=1, callsUsed=13, meteredCalls=9, workerCalls=[4, 2, 3, 2, 2])
            return receipt

        self.run_mission(reply=revised)
        prompt = self.assert_single_mission()
        self.assertEqual(json.loads((self.run / "mission.json").read_text()), revised(prompt))
        draft = (self.run / "PR.md").read_text()
        self.assertIn("13 provider calls", draft)
        self.assertIn("The reviewer requested one correction", draft)
        self.assertIn("""| Role | Calls used | Limit |
| --- | ---: | ---: |
| Planner | 4 | 4 |
| Source researcher | 2 | 4 |
| Boundary researcher | 3 | 4 |
| Implementer | 2 | 2 |
| Reviewer | 2 | 2 |""", draft)
        self.assertNotIn("Reported tokens", draft)

    def test_draft_separates_missing_and_zero_usage_and_groups_the_review(self):
        def measured(prompt):
            receipt = mission_receipt(prompt)
            rows = [(1, 0, 0), (2, 1, 0), (2, 2, 103), (2, 1, 1100)]
            receipt["task"].update(workerCalls=[1, 2, 2, 1, 1], meteredCalls=4, phaseUsage=[
                dict(callsUsed=calls, meteredCalls=metered, reportedTokens=tokens)
                for calls, metered, tokens in rows])
            return receipt

        self.run_mission(reply=measured)
        draft = (self.run / "PR.md").read_text()
        self.assertIn("""| Phase | Metered calls | Reported tokens |
| --- | ---: | ---: |
| Planning | 0 / 1 | Unreported |
| Source research | 1 / 2 | 0 |
| Boundary research | 2 / 2 | 103 |
| Implementation + review | 1 / 2 | 1,100 |
| Total | 4 / 7 | 1,203 |""", draft)
        self.assertNotIn("Research note", draft)

    def test_source_repair_maps_original_utf8_locations_in_proposal_order(self):
        edits = [dict(path=REFERENCE, old="✓\n// End", input="✓\n// Last line"),
                 dict(path=REFERENCE, old="Counter", input="Value")]
        offset = REFERENCE_TEXT.encode().index(edits[0]["old"].encode())

        def fixed(prompt):
            receipt = mission_receipt(prompt, dict(ANSWER, edits=edits))
            receipt["task"].update(repairs=1, callsUsed=6, meteredCalls=6, workerCalls=[1, 1, 1, 2, 1])
            receipt["sourceCheck"] = dict(repaired=True, edits=[
                dict(path=REFERENCE, start=offset, end=offset + len(edits[0]["old"].encode()), line=2),
                dict(path=REFERENCE, start=3, end=10, line=1),
            ])
            return receipt

        self.run_mission(reply=fixed)
        prompt = self.assert_single_mission()
        self.assertEqual(json.loads((self.run / "mission.json").read_text()), fixed(prompt))
        draft = (self.run / "PR.md").read_text()
        self.assertIn("Hex corrected a source mismatch before model review.", draft)
        self.assertIn("| Implementer | 2 | 2 |", draft)
        self.assertIn("| Reviewer | 1 | 2 |", draft)
        self.assertLess(draft.index("src/counter.rt:2"), draft.index("src/counter.rt:1"))
        self.assertNotIn("Last line", draft)
        self.assertNotIn("Counter reference", draft)
        self.assertIn("Last line", (self.run / "checkout" / REFERENCE).read_text())

    def test_mission_rejects_stale_staged_research_even_if_the_edit_still_matches(self):
        def stale(prompt):
            (self.run / "workspace" / REFERENCE).write_text("different reference\n")
            return mission_receipt(prompt)

        with self.assertRaises(ValueError):
            self.run_mission(reply=stale)
        self.assert_uncommitted_mission()
        self.verify.assert_not_called()
        self.assertFalse((self.run / "change.diff").exists())
        self.assertEqual((self.run / "checkout" / SOURCE).read_text(), "one\n")

    def test_mission_matches_each_location_before_applying_any_edit(self):
        first = dict(path=SOURCE, start=0, end=3, line=1)
        second = dict(path=REFERENCE, start=3, end=10, line=1)
        proposal = dict(ANSWER, edits=[EDIT, dict(path=REFERENCE, old="Counter", input="Value")])
        for i, locations in enumerate((
            [first], [second, first], [first, dict(second, line=2)], [first, dict(second, start=2)],
            [first, dict(second, end=9)], [first, dict(second, path="src/other.rt")],
        )):
            with self.subTest(locations=locations):
                self.run = self.run.parent / f"mismatch-{i}"
                self.run.mkdir()
                self.HexSession.reset_mock()

                def mismatch(prompt):
                    receipt = mission_receipt(prompt, proposal)
                    receipt["sourceCheck"]["edits"] = locations
                    return receipt

                with self.assertRaises(ValueError):
                    self.run_mission(reply=mismatch)
                self.assert_uncommitted_mission()
                self.verify.assert_not_called()
                self.assertFalse((self.run / "change.diff").exists())
                self.assertEqual((self.run / "checkout" / SOURCE).read_text(), "one\n")
                self.assertEqual((self.run / "checkout" / REFERENCE).read_text(), REFERENCE_TEXT)

    def test_invalid_mission_proposal_cannot_fall_back_to_an_earlier_report(self):
        def invalid(prompt):
            return mission_receipt(prompt, dict(ANSWER, command="skip checks"))

        with self.assertRaises(ValueError):
            self.run_mission(reply=invalid)
        prompt = self.assert_uncommitted_mission()
        self.verify.assert_not_called()
        self.assertEqual(json.loads((self.run / "mission.json").read_text()), invalid(prompt))
        self.assertEqual((self.run / "checkout" / SOURCE).read_text(), "one\n")

    def test_mission_timeout_is_not_replayed(self):
        with self.assertRaises(TimeoutError):
            self.run_mission(reply=TimeoutError())
        self.assert_uncommitted_mission()
        self.assertFalse((self.run / "failure.json").exists())
        self.verify.assert_not_called()
        self.assertFalse((self.run / "mission.json").exists())

    def test_confirmed_review_rejection_leaves_local_evidence_but_no_candidate(self):
        self.run = self.run.with_name("draft-evidence")
        self.run.mkdir(mode=0o700)
        self.session.mission.side_effect = rejected_mission
        with self.assertRaisesRegex(RuntimeError, r"reviewer rejected both.*draft-evidence/failure.json") as error:
            develop.propose(self.root, self.run, [SOURCE, REFERENCE], "Fix the counter", "full", mission=True, watch=True)
        self.assert_uncommitted_mission()
        self.verify.assert_not_called()
        self.assertFalse((self.run / "mission.json").exists())
        self.assertFalse((self.run / "change.diff").exists())
        self.assertFalse((self.run / "response.json").exists())
        self.assertFalse((self.run / "feedback.json").exists())
        failure = (self.run / "failure.json").read_text()
        self.assertEqual(json.loads(failure)["kind"], "reviewer")
        view = json.loads((self.run / "progress.json").read_text())
        self.assertEqual((view["stage"], view["task"]["reviewState"]), ("stopped", "rejected"))
        self.assertEqual(view["reviewNote"], str(error.exception))
        self.assertNotIn("private feedback", json.dumps(view))
        for value in (SOURCE, "private feedback", "Fix the counter"):
            self.assertNotIn(value, failure + str(error.exception))

    def test_opted_in_feedback_is_private_even_with_watch_chat(self):
        self.run = self.run.with_name("draft-feedback")
        self.run.mkdir(mode=0o700)
        prefix = "Private correction ✓. Do not retry this request. "
        note = prefix + "x" * (512 - len(prefix.encode()))
        output = io.StringIO()
        with patch.object(sys, "stdout", output), patch.object(sys, "stderr", output):
            with self.assertRaises(RuntimeError) as error:
                self.run_mission(reply=lambda prompt: rejected_mission(prompt, reviewNote=note),
                                 save_feedback=True, watch_chat=True)
        prompt = self.assert_uncommitted_mission()
        self.verify.assert_not_called()
        path = self.run / "feedback.json"
        info = path.lstat()
        self.assertTrue(stat.S_ISREG(info.st_mode))
        self.assertEqual((stat.S_IMODE(info.st_mode), info.st_nlink), (0o600, 1))
        run_id = mission_receipt(prompt)["task"]["runId"]
        feedback = json.loads(path.read_bytes())
        self.assertIs(type(feedback["version"]), int)
        self.assertEqual(feedback, dict(version=1, runId=run_id, note=note))
        failure = json.loads((self.run / "failure.json").read_bytes())
        self.assertEqual((failure["kind"], failure["runId"]), ("reviewer", run_id))
        view = json.loads((self.run / "progress.json").read_bytes())
        self.assertEqual((view["stage"], view["task"]["reviewState"]), ("stopped", "rejected"))
        for public in (output.getvalue(), str(error.exception), json.dumps(view), json.dumps(failure)):
            self.assertNotIn("Private correction", public)
        for name in ("mission.json", "response.json", "change.diff", "recheck.json"):
            self.assertFalse((self.run / name).exists())

    def test_feedback_requires_valid_single_line_text_and_a_confirmed_rejection(self):
        changes = [dict(reviewNote=note) for note in (
            None, "  ", "private\nfeedback", "private\x85feedback", "a\u2028b", "a\u2029b", "λ" * 256 + "x",
        )]
        changes.extend((dict(prompt="another task"), dict(reviewState="checking"), dict(callsUsed=6)))
        for index, fields in enumerate(changes):
            with self.subTest(fields=fields):
                self.run = self.run.with_name(f"draft-invalid-{index}")
                self.run.mkdir(mode=0o700)
                self.HexSession.reset_mock()

                def rejected(prompt):
                    rejected_mission(prompt, runId=f"{index:032x}", **fields)

                with self.assertRaises(RuntimeError):
                    self.run_mission(reply=rejected, save_feedback=True)
                self.assert_single_mission()
                self.verify.assert_not_called()
                self.assertFalse((self.run / "feedback.json").exists())

    def test_interrupted_repair_does_not_save_a_previous_review_note(self):
        self.run = self.run.with_name("draft-interrupted")
        self.run.mkdir(mode=0o700)

        def interrupted(prompt):
            task = dict(mission_receipt(prompt)["task"], status="interrupted", completed=3,
                        reviewState="repairing", reviewNote="Earlier private note")
            raise develop.MissionStopped(task)

        with self.assertRaises(develop.MissionStopped) as error:
            self.run_mission(reply=interrupted, save_feedback=True, watch_chat=True)
        self.assert_single_mission()
        self.verify.assert_not_called()
        self.assertFalse((self.run / "feedback.json").exists())
        self.assertNotIn("Earlier private note", str(error.exception) + (self.run / "progress.json").read_text())

    def test_an_approval_does_not_create_rejection_feedback(self):
        self.run = self.run.with_name("draft-approved")
        self.run.mkdir(mode=0o700)
        self.run_mission(save_feedback=True)
        self.assert_single_mission()
        self.assertFalse((self.run / "feedback.json").exists())

    def test_feedback_cannot_enable_a_plain_request(self):
        with self.assertRaises(ValueError):
            develop.propose(self.root, self.run, [SOURCE], "Fix the counter", "full", save_feedback=True)
        self.HexSession.assert_not_called()
        self.assertEqual(list(self.run.iterdir()), [])

    def test_save_feedback_cli_only_accepts_a_new_mission(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.addCleanup(signal.signal, signal.SIGTERM, signal.getsignal(signal.SIGTERM))

        def invoke(*args):
            with patch.object(sys, "argv", ["develop", "--save-feedback", *args]):
                develop.main()

        with patch.object(develop, "ROOT", self.root), patch.object(sys, "stderr"), \
                patch.object(develop, "propose") as propose, patch.object(develop, "recheck") as recheck:
            for args in (("--file", SOURCE, "Fix the counter"), ("--recheck", "draft-example")):
                with self.subTest(args=args):
                    with self.assertRaises(SystemExit) as failure:
                        invoke(*args)
                    self.assertEqual(failure.exception.code, 2)
            propose.assert_not_called()
            recheck.assert_not_called()
            for short in ("--s", "--save", "--save-feed"):
                with patch.object(sys, "argv", ["develop", short, "--mission", "--file", SOURCE, "Fix the counter"]):
                    with self.assertRaises(SystemExit) as failure:
                        develop.main()
                    self.assertEqual(failure.exception.code, 2)
            propose.assert_not_called()
            self.assertEqual(list(self.run.parent.iterdir()), [self.run])
            invoke("--mission", "--file", SOURCE, "Fix the counter")
            propose.assert_called_once()
            self.assertIs(propose.call_args.kwargs["mission"], True)
            self.assertIs(propose.call_args.kwargs["save_feedback"], True)

    def test_mission_verification_failure_leaves_only_the_receipt_and_diff_for_review(self):
        self.verify.side_effect = RuntimeError("Proof failed")
        with self.assertRaisesRegex(RuntimeError, "Proof failed"):
            self.run_mission()
        prompt = self.assert_uncommitted_mission()
        self.verify.assert_called_once_with(self.root, self.run / "checkout", self.run, "full")
        self.assertEqual(json.loads((self.run / "mission.json").read_text()), mission_receipt(prompt))
        self.assertIn("+two", (self.run / "change.diff").read_text())


if __name__ == "__main__":
    unittest.main()

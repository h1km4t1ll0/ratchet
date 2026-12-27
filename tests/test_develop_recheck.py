"""Rebuild one reviewed edit locally without reopening a provider session."""

from contextlib import nullcontext
from dataclasses import replace
import json
import os
from pathlib import Path
import signal
import stat
import sys
import tempfile
import unittest
from unittest.mock import ANY, patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_develop as fixtures
from test_develop import SOURCE, REFERENCE, develop, mission_receipt


def snapshot(folder):
    return {path.relative_to(folder): (path.stat().st_mtime_ns, path.read_bytes())
            for path in folder.rglob("*") if not path.is_symlink() and path.is_file()}


class SavedUsage(unittest.TestCase):
    def test_restore_reconciles_every_phase_before_reusing_an_approval(self):
        receipt = mission_receipt("goal")
        usage = [dict(callsUsed=c, meteredCalls=m, reportedTokens=t)
                 for c, m, t in ((1, 1, 1), (2, 0, 0), (2, 1, 11), (2, 1, 30))]
        task = receipt["task"]
        task.update(workerCalls=[1, 2, 2, 1, 1], phaseUsage=usage, meteredCalls=3, reportedTokens=42)
        response = dict(answer=receipt["reports"][-1], calls=7)
        saved = develop.recovery.SavedMission("draft-test", "a" * 40, [SOURCE], "goal", task["runId"],
                                              json.dumps(receipt).encode(), json.dumps(response).encode(), b"")
        self.assertEqual(saved.restore("goal"), receipt)

        def altered(first):
            return dict(phaseUsage=[first, *usage[1:]])

        row = usage[0]
        for change in (
            dict(phaseUsage=None), dict(phaseUsage={}), dict(phaseUsage=usage[:-1]),
            dict(phaseUsage=usage + [row]), altered(None), altered([1, 1, 1]), altered(dict(row, extra=0)),
            altered(dict(callsUsed=1, meteredCalls=1)), altered(dict(row, callsUsed=True)),
            altered(dict(row, meteredCalls=True)), altered(dict(row, reportedTokens=True)),
            altered(dict(row, callsUsed=1.0)), dict(meteredCalls=3.0), dict(reportedTokens=42.0),
            dict(reportedTokens=41), dict(meteredCalls=4), dict(workerCalls=[2, 2, 1, 1, 1]),
            dict(**altered(dict(row, meteredCalls=2)), meteredCalls=4),
            dict(**altered(dict(row, meteredCalls=0)), meteredCalls=2),
            dict(**altered(dict(row, reportedTokens=-1)), reportedTokens=40),
            dict(**altered(dict(row, reportedTokens=2**32)), reportedTokens=2**32 + 41),
        ):
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                raw = json.dumps(dict(receipt, task=dict(task, **change))).encode()
                replace(saved, mission=raw).restore("goal")
        for missing in ("workerCalls", "meteredCalls", "reportedTokens"):
            with self.subTest(missing=missing), self.assertRaises(RuntimeError):
                raw = json.dumps(dict(receipt, task={k: v for k, v in task.items() if k != missing})).encode()
                replace(saved, mission=raw).restore("goal")


class RecheckCLI(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.addCleanup(os.umask, os.umask(0o077))
        self.addCleanup(signal.signal, signal.SIGTERM, signal.getsignal(signal.SIGTERM))

    def invoke(self, *args):
        with patch.object(develop, "ROOT", self.root), patch.object(sys, "stderr"), \
                patch.object(sys, "argv", ["develop", "--recheck", *args]):
            develop.main()

    def test_conflicting_options_and_bad_names_fail_before_creating_a_run(self):
        invalid = [("draft-example", *extra) for extra in (
            ("--file", SOURCE), ("--mission",), ("Fix the counter",), ("--verify", "interface"))]
        invalid.extend((name,) for name in ("", "example", "draft-", "../draft-example",
                                            "/tmp/draft-example", "draft-example/.", "draft-extra space"))
        with patch.object(develop, "propose") as propose, patch.object(develop, "recheck") as recheck:
            for args in invalid:
                with self.subTest(args=args):
                    with self.assertRaises(SystemExit) as failure:
                        self.invoke(*args)
                    self.assertEqual(failure.exception.code, 2)
                    self.assertFalse((self.root / "build").exists())
            propose.assert_not_called()
            recheck.assert_not_called()

    def test_recheck_routes_to_a_fresh_private_run_and_forwards_viewer_options(self):
        seen = {"draft-example"}
        with patch.object(develop, "propose") as propose, patch.object(develop, "recheck") as recheck:
            for options in ([], ["--watch"], ["--watch-chat", "--verify", "full"]):
                with self.subTest(options=options):
                    self.invoke("draft-example", *options)
                    run = recheck.call_args.args[1]
                    recheck.assert_called_once_with(self.root, run, "draft-example", watch="--watch" in options,
                                                    watch_chat="--watch-chat" in options)
                    self.assertEqual(run.parent, self.root / "build/develop")
                    self.assertTrue(run.name.startswith("draft-"))
                    self.assertNotIn(run.name, seen)
                    seen.add(run.name)
                    self.assertEqual(stat.S_IMODE(run.stat().st_mode), 0o700)
                    self.assertEqual(list(run.iterdir()), [])
                    recheck.reset_mock()
            propose.assert_not_called()


class Recheck(unittest.TestCase):
    def setUp(self):
        project = fixtures.Develop()
        self.addCleanup(project.doCleanups)
        project.setUp()
        self.root, self.git = project.root, project.git
        self.HexSession, self.verify, self.session = project.HexSession, project.verify, project.session
        self.base = self.git("rev-parse", "HEAD")
        self.original = project.run.with_name("draft-example")
        self.original.mkdir(mode=0o700)

    def prepare(self, failure=None):
        def check_saved(*_):
            manifest = self.original / "recheck.json"
            self.assertEqual(stat.S_IMODE(manifest.stat().st_mode), 0o600)
            self.assertIsInstance(json.loads(manifest.read_bytes()), dict)
            self.assertIn(b"+two", (self.original / "change.diff").read_bytes())
            if failure:
                raise failure

        self.session.mission.side_effect = mission_receipt
        self.session.calls = 7
        self.verify.side_effect = check_saved
        with self.assertRaises(type(failure)) if failure else nullcontext():
            develop.propose(self.root, self.original, [SOURCE, REFERENCE], "Fix the counter",
                            "interface", mission=True)
        self.verify.assert_called_once_with(self.root, self.original / "checkout", self.original, "interface")
        self.verify.reset_mock(side_effect=True)
        self.HexSession.reset_mock()

    def fresh(self):
        return Path(tempfile.mkdtemp(dir=self.original.parent, prefix="draft-"))

    def recheck(self, run, name=None, **options):
        before = snapshot(self.original)
        try:
            develop.recheck(self.root, run, self.original.name if name is None else name, **options)
        finally:
            self.HexSession.assert_not_called()
            self.session.ask.assert_not_called()
            self.session.mission.assert_not_called()
            self.assertEqual(snapshot(self.original), before)
            self.assertEqual((self.root / SOURCE).read_text(), "unsaved\n")

    def reject(self, name=None):
        run = self.fresh()
        with self.assertRaises((ValueError, RuntimeError, OSError)):
            self.recheck(run, name)
        self.verify.assert_not_called()
        self.assertFalse((run / "PR.md").exists())

    def test_interface_draft_gets_a_fresh_branch_and_full_verification(self):
        self.prepare()
        run = self.fresh()
        clone = run / "checkout"
        diff = (self.original / "change.diff").read_bytes()
        receipt = json.loads((self.original / "mission.json").read_bytes())

        def checking(*_):
            self.assertEqual(self.git("rev-parse", "HEAD", folder=clone), self.base)
            self.assertEqual((clone / SOURCE).read_text(), "two\n")
            self.assertEqual((run / "change.diff").read_bytes(), diff)
            self.assertFalse((run / "PR.md").exists())

        self.verify.side_effect = checking
        self.recheck(run)
        self.verify.assert_called_once_with(self.root, clone, run, "full")
        self.assertEqual(self.git("rev-parse", "HEAD^", folder=clone), self.base)
        self.assertEqual(self.git("branch", "--show-current", folder=clone), "hex/" + run.name)
        self.assertEqual(self.git("diff", "HEAD^", "HEAD", folder=clone), diff.decode().strip())
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual(json.loads((run / "mission.json").read_bytes()), receipt)
        self.assertFalse((run / "progress.json").exists())
        self.assertFalse((self.original / "progress.json").exists())
        draft = (run / "PR.md").read_text()
        for value in (self.original.name, receipt["task"]["runId"], "hex/" + run.name,
                      self.git("rev-parse", "HEAD", folder=clone), "verdict passed", SOURCE, REFERENCE):
            self.assertIn(value, draft)
        self.assertRegex(draft, r"(?i)\b(?:0|zero|no)\s+(?:\w+\s+){0,3}calls?\b")
        for private in ("Research note", "Discarded alternative", receipt["task"]["reviewKey"]):
            self.assertNotIn(private, draft)

    def test_interrupted_verification_needs_neither_old_checkout_nor_workspace(self):
        self.prepare(KeyboardInterrupt())
        self.assertFalse((self.original / "PR.md").exists())
        for name in ("checkout", "workspace"):
            (self.original / name).rename(self.root / name)
        run = self.fresh()
        self.recheck(run, watch=True)
        self.verify.assert_called_once_with(self.root, run / "checkout", run, "full", on_stage=ANY)
        view = json.loads((run / "progress.json").read_bytes())
        self.assertEqual((view["stage"], view["mode"], view["recheckOf"]), ("ready", "full", self.original.name))
        self.assertNotIn("retryDraft", view)
        self.assertEqual(view["revision"], self.git("rev-parse", "HEAD", folder=run / "checkout"))
        self.assertEqual(view["diff"], (self.original / "change.diff").read_text())
        for key in ("chat", "reviewKey", "prompt"):
            self.assertNotIn(key, view)
            self.assertNotIn(key, view["task"])

    def test_failed_or_cancelled_recheck_never_publishes_a_verdict(self):
        self.prepare(RuntimeError("Original check failed"))
        for failure in (RuntimeError("Proof failed"), KeyboardInterrupt()):
            with self.subTest(failure=failure):
                run = self.fresh()
                def stop(*_, on_stage):
                    on_stage("setup")
                    on_stage("proof")
                    raise failure

                self.verify.side_effect = stop
                with self.assertRaises(type(failure)):
                    self.recheck(run, watch_chat=True)
                self.verify.assert_called_once_with(self.root, run / "checkout", run, "full", on_stage=ANY)
                self.verify.reset_mock()
                self.assertEqual(self.git("rev-parse", "HEAD", folder=run / "checkout"), self.base)
                self.assertFalse((run / "PR.md").exists())
                view = json.loads((run / "progress.json").read_bytes())
                self.assertEqual((view["stage"], view["recheckOf"]), ("stopped", self.original.name))
                self.assertEqual((view["checkStage"], view["retryDraft"]), ("proof", self.original.name))
                self.assertNotIn("Proof failed", json.dumps(view))
                self.assertNotIn("revision", view)
                reports = json.loads((self.original / "mission.json").read_bytes())["reports"]
                self.assertEqual(view["chat"], reports[:3])

    def test_only_intact_verified_inputs_offer_the_recheck_command(self):
        for mode, damaged in (("interface", False), ("full", False), ("full", True)):
            with self.subTest(mode=mode, damaged=damaged):
                run = self.fresh()
                self.session.mission.side_effect = mission_receipt
                self.session.calls = 7

                def check(*_, on_stage):
                    on_stage("setup")
                    on_stage(mode if mode == "interface" else "tests")
                    if mode == "full":
                        if damaged:
                            (run / "change.diff").write_text("stale")
                        raise RuntimeError("private test log")

                self.verify.side_effect = check
                with self.assertRaises(RuntimeError) if mode == "full" else nullcontext():
                    develop.propose(self.root, run, [SOURCE], "Fix the counter", mode, mission=True, watch=True)
                data = json.loads((run / "progress.json").read_text())
                self.assertEqual(data.get("retryDraft"), None if damaged else run.name)
                self.assertNotIn("private test log", json.dumps(data))

    def test_interrupted_check_does_not_suggest_a_retry_on_a_new_head(self):
        self.prepare()
        run = self.fresh()

        def stop(*_, on_stage):
            on_stage("proof")
            self.git("commit", "--allow-empty", "-qm", "Concurrent commit")
            raise KeyboardInterrupt()

        self.verify.side_effect = stop
        with self.assertRaises(KeyboardInterrupt):
            self.recheck(run, watch=True)
        view = json.loads((run / "progress.json").read_bytes())
        self.assertEqual((view["stage"], view["checkStage"]), ("stopped", "proof"))
        self.assertIsNone(view.get("retryDraft"))
        self.assertFalse((run / "PR.md").exists())

    def test_late_candidate_edit_invalidates_the_verdict(self):
        self.prepare()
        run = self.fresh()
        clone = run / "checkout"
        self.verify.side_effect = lambda *_: (clone / SOURCE).write_text("late\n")
        with self.assertRaises(ValueError):
            self.recheck(run)
        self.verify.assert_called_once_with(self.root, clone, run, "full")
        self.assertEqual(self.git("rev-parse", "HEAD", folder=clone), self.base)
        self.assertFalse((run / "PR.md").exists())

    def test_receipt_survives_session_teardown_failure(self):
        self.session.mission.side_effect = mission_receipt
        self.session.calls = 7
        self.HexSession.return_value.__exit__.side_effect = RuntimeError("Cleanup timed out")
        with self.assertRaisesRegex(RuntimeError, "Cleanup timed out"):
            develop.propose(self.root, self.original, [SOURCE], "Fix the counter", "full", mission=True)
        receipt = json.loads((self.original / "mission.json").read_bytes())
        self.assertEqual(receipt, mission_receipt(self.session.mission.call_args.args[0]))
        self.verify.assert_not_called()
        self.assertFalse((self.original / "PR.md").exists())

    def early_stop(self, run, reply, error, close=None):
        self.session.mission.side_effect = reply
        self.session.calls = 7
        self.HexSession.return_value.__exit__.side_effect = close
        with self.assertRaises(error):
            develop.propose(self.root, run, [SOURCE, REFERENCE], "Fix the counter", "full", mission=True, watch=True)
        self.session.mission.assert_called_once()
        self.HexSession.return_value.__exit__.assert_called_once()
        self.verify.assert_not_called()
        self.assertFalse((run / "PR.md").exists())
        self.assertEqual(self.git("rev-parse", "HEAD", folder=run / "checkout"), self.base)
        self.HexSession.reset_mock(side_effect=True)
        view = json.loads((run / "progress.json").read_bytes())
        self.assertEqual(view["stage"], "stopped")
        self.assertNotIn("revision", view)
        return view

    def assert_recoverable(self, view):
        self.assertEqual((view.get("checkStage"), view.get("retryDraft")), ("prepare", self.original.name))
        diff = (self.original / "change.diff").read_bytes()
        self.assertIn(b"-one\n+two\n", diff)
        run = self.fresh()
        self.recheck(run)
        clone = run / "checkout"
        self.verify.assert_called_once_with(self.root, clone, run, "full")
        self.assertEqual((run / "change.diff").read_bytes(), diff)
        self.assertEqual(self.git("diff", "HEAD^", "HEAD", folder=clone), diff.decode().strip())
        self.assertEqual((clone / SOURCE).read_text(), "two\n")
        self.assertIn(self.original.name, (run / "PR.md").read_text())

    def test_complete_checkpoint_precedes_teardown_and_checkout_writes(self):
        def cleanup(*_):
            self.assertEqual((self.original / "checkout" / SOURCE).read_text(), "one\n")
            for name in ("mission.json", "response.json", "change.diff", "recheck.json"):
                path = self.original / name
                self.assertTrue(path.is_file(), f"Missing {name} at session exit")
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
            self.assertEqual(json.loads((self.original / "recheck.json").read_bytes())["version"], 1)
            develop.recovery.load(self.root, self.original.name)
            raise RuntimeError("Private cleanup error")

        view = self.early_stop(self.original, mission_receipt, RuntimeError, cleanup)
        self.assertNotIn("Private cleanup error", json.dumps(view))
        self.assert_recoverable(view)

    def test_damaged_checkout_stops_locally_but_the_approved_patch_can_be_rebuilt(self):
        source = self.original / "checkout" / SOURCE

        def changed(prompt):
            source.write_text("unrelated change\n")
            return mission_receipt(prompt)

        view = self.early_stop(self.original, changed, ValueError)
        self.assertEqual(source.read_text(), "unrelated change\n")
        self.assert_recoverable(view)

    def test_teardown_failure_cannot_suggest_damaged_or_stale_inputs(self):
        for change in ("diff", "base"):
            with self.subTest(change=change):
                run = self.fresh()

                def cleanup(*_):
                    self.assertTrue((run / "recheck.json").is_file(), "Expected checkpoint before cleanup")
                    if change == "diff":
                        (run / "change.diff").write_text("stale")
                    else:
                        self.git("commit", "--allow-empty", "-qm", "Concurrent commit")
                    raise RuntimeError("Cleanup timed out")

                view = self.early_stop(run, mission_receipt, RuntimeError, cleanup)
                self.assertIsNone(view.get("retryDraft"))
                self.reject(run.name)

    def test_no_checkpoint_without_approval_and_exact_workspace_and_locations(self):
        for cause, error in (("unconfirmed", TimeoutError), ("rejected", RuntimeError),
                             ("stale research", ValueError), ("wrong location", ValueError)):
            with self.subTest(cause=cause):
                run = self.fresh()

                def finish(prompt):
                    if cause == "unconfirmed":
                        raise TimeoutError("Review did not finish")
                    receipt = mission_receipt(prompt)
                    if cause == "rejected":
                        receipt["task"].update(status="failed", completed=3, reviewState="rejected",
                                               repairs=1, workerCalls=[1, 1, 1, 2, 2])
                        raise develop.MissionRejected(receipt["task"], 7)
                    if cause == "stale research":
                        (run / "workspace" / REFERENCE).write_text("new research\n")
                    else:
                        receipt["sourceCheck"]["edits"][0]["line"] = 2
                    return receipt

                view = self.early_stop(run, finish, error)
                self.assertIsNone(view.get("retryDraft"))
                self.assertFalse((run / "recheck.json").exists())
                self.assertFalse((run / "change.diff").exists())
                self.assertEqual((run / "checkout" / SOURCE).read_text(), "one\n")

    def test_verdict_cannot_publish_swapped_review_material(self):
        self.prepare()
        for name in ("change.diff", "mission.json", "response.json"):
            with self.subTest(name=name):
                run = self.fresh()
                self.verify.side_effect = lambda *_: (run / name).write_text("different")
                with self.assertRaises(ValueError):
                    self.recheck(run)
                self.assertEqual(self.git("rev-parse", "HEAD", folder=run / "checkout"), self.base)
                self.assertFalse((run / "PR.md").exists())

    def test_even_an_unrelated_commit_invalidates_the_original_base(self):
        self.prepare()
        (self.root / "other").write_text("unrelated\n")
        self.git("add", "other")
        self.git("commit", "-qm", "Unrelated change")
        self.reject()

    def test_a_plain_proposal_cannot_be_rechecked_as_a_reviewed_mission(self):
        develop.propose(self.root, self.original, [SOURCE], "Fix the counter", "interface")
        self.assertTrue((self.original / "PR.md").is_file())
        self.assertFalse((self.original / "recheck.json").exists())
        self.verify.reset_mock()
        self.HexSession.reset_mock()
        self.reject()

    def test_missing_modified_or_linked_evidence_stops_before_verification(self):
        self.prepare()
        for name, old, new in (("mission.json", b"Research note", b"Other finding"),
                               ("response.json", b"Fix the counter", b"Change the counter"),
                               ("change.diff", b"+two", b"+three"),
                               ("recheck.json", b"{", b'{"unexpected":true,')):
            path = self.original / name
            saved = self.root / name
            raw = path.read_bytes()
            self.assertIn(old, raw)
            with self.subTest(name=name, change="modified"):
                path.write_bytes(raw.replace(old, new, 1))
                self.reject()
            path.write_bytes(raw)
            path.rename(saved)
            with self.subTest(name=name, change="missing"):
                self.reject()
            with self.subTest(name=name, change="linked"):
                path.symlink_to(saved)
                self.reject()
            path.unlink()
            saved.rename(path)

    def test_receipt_and_source_checks_are_independent_of_the_file_checksum(self):
        self.prepare()
        saved = develop.recovery.load(self.root, self.original.name)
        receipt = json.loads(saved.mission)
        edits = receipt["sourceCheck"]["edits"]
        response = json.loads(saved.response)
        for field, altered in (
            ("goal", "Replace a different value"),
            ("run_id", "e3" * 16),
            ("files", saved.files[::-1]),
            ("response", json.dumps(dict(response, calls=7.0)).encode()),
            ("response", json.dumps(dict(response, answer=receipt["reports"][1])).encode()),
            ("mission", json.dumps(dict(receipt, task=dict(receipt["task"], reviewState="rejected"))).encode()),
            ("mission", json.dumps(dict(receipt, sourceCheck=dict(repaired=False,
                edits=[dict(edits[0], line=2)]))).encode()),
            ("diff", saved.diff.replace(b"+two", b"+three")),
        ):
            with self.subTest(field=field), patch.object(develop.recovery, "load",
                                                         return_value=replace(saved, **{field: altered})):
                self.reject()

    def test_public_or_hard_linked_metadata_is_not_trusted(self):
        self.prepare()
        path = self.original / "recheck.json"
        path.chmod(0o644)
        self.reject()
        path.chmod(0o600)
        os.link(path, self.root / "other-copy")
        self.reject()

    def test_only_a_direct_unlinked_draft_name_is_allowed(self):
        self.prepare()
        alias = self.original.with_name("draft-alias")
        alias.symlink_to(self.original, target_is_directory=True)
        for name in (alias.name, str(self.original), "../develop/draft-example", "./draft-example",
                     "draft-example/.", "draft-example/../draft-example"):
            with self.subTest(name=name):
                self.reject(name)


if __name__ == "__main__":
    unittest.main()

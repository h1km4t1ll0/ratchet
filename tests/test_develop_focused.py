"""One reviewed implementation phase, with no live provider, containers or services."""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_develop_chat as chat
import test_develop_session as disposable
from test_develop_chat import CHAT, FILES, GOAL, PAIR, TENANT, chat_host, develop, start
import failures
from progress import public_task
import recovery
from session import mission_receipt

FILE = FILES[0]
SOURCE = "original\n"
PROPOSAL = dict(title="Change sample", summary="For review.",
                edits=[dict(path=FILE, old="original", input="replacement")])


def receipt(prompt, repairs=0, local=False):
    counts = [0, 0, 0, 1 + repairs, 1 + repairs - int(local)]
    usage = dict(callsUsed=sum(counts), meteredCalls=1, reportedTokens=21)
    task = dict(id="mission", runId="a1" * 16, prompt=prompt, status="completed", phases=1,
                completed=1, callLimit=4, workerCalls=counts, parallelism=1, dependencies=[[]],
                reviewState="approved", reviewNote="private", repairs=repairs, phaseUsage=[usage], **usage)
    return dict(task=task, reports=[json.dumps(PROPOSAL)],
                sourceCheck=dict(repaired=local, edits=[dict(path=FILE, start=0, end=8, line=1)]))


def raw(payload):
    return json.dumps(payload).encode()


class Focused(unittest.TestCase):
    def test_worker_usage_splits_the_one_phase_between_active_roles_only(self):
        empty = dict(callsUsed=0, meteredCalls=0, reportedTokens=0)
        for repairs, local in ((0, False), (1, True), (1, False)):
            body = receipt(GOAL, repairs, local)
            task = body["task"]
            impl, review = task["workerCalls"][-2:]
            task["workerUsage"] = [empty.copy() for _ in range(3)] + [
                dict(callsUsed=impl, meteredCalls=1, reportedTokens=21), dict(empty, callsUsed=review)]
            self.assertEqual(mission_receipt(raw(body), GOAL, impl + review, focused=True), body)
            self.assertEqual(public_task(task)["workerUsage"], task["workerUsage"])
            table = develop._worker_usage(task)
            self.assertIn(f"| Implementer | {impl} | 2 | 1 / {impl} | 21 |", table)
            self.assertNotIn("Planner", table)
            task["workerUsage"][0]["callsUsed"] = 1
            with self.assertRaises(RuntimeError):
                mission_receipt(raw(body), GOAL, impl + review, focused=True)

    def test_exact_utf8_scope_without_any_truncation(self):
        source = "雪" * 2000 + "\n"
        limit = develop.focus_bytes(FILE, len(source.encode()))
        self.assertTrue(0 < limit < 4096)
        goal = "✓" + "x" * (limit - 3)
        prompt = develop.request(goal, {FILE: source}, True, focused=True)
        self.assertEqual(len(prompt.encode()), 8192)
        self.assertTrue(prompt.endswith(FILE + "\n" + source))
        self.assertNotIn(develop.RESEARCH, prompt)
        for text, files in ((goal + "!", {FILE: source}), (goal, {FILE: ""}),
                            (goal, dict.fromkeys(FILES, "short")), ("a", {FILE: "雪" * 3000})):
            with self.assertRaises(ValueError):
                develop.request(text, files, True, focused=True)

    def test_cli_allows_progress_but_never_chat_reports_or_partial_checks(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(develop, "ROOT", Path(temp).resolve()), \
                patch.object(develop, "propose") as propose, patch.object(sys, "stderr"), \
                patch.object(sys, "stdout"), patch.object(develop.signal, "signal"), patch.object(develop.os, "umask"):
            argv = ["develop", "--focused", "--file", FILE, GOAL]
            for extra in (["--file", FILES[1]], ["--verify", "interface"], ["--watch-chat"],
                          ["--recheck", "draft-test"]):
                with patch.object(sys, "argv", argv + extra), self.assertRaises(SystemExit) as error:
                    develop.main()
                self.assertEqual(error.exception.code, 2)
            propose.assert_not_called()
            with patch.object(sys, "argv", argv):
                develop.main()
            self.assertTrue(propose.call_args.kwargs["mission"])
            self.assertTrue(propose.call_args.kwargs["focused"])
            self.assertEqual(propose.call_args.args[-1], "full")
            self.assertFalse(propose.call_args.kwargs["watch"])
            with patch.object(sys, "argv", argv + ["--watch"]):
                develop.main()
            self.assertTrue(propose.call_args.kwargs["watch"])
            self.assertFalse(propose.call_args.kwargs["watch_chat"])

    def test_dispatch_requires_a_fresh_independently_reviewed_source_checked_mission(self):
        fx = disposable.SessionTests()
        self.addCleanup(fx.doCleanups)
        fx.setUp()
        fx.receipt = raw(receipt(GOAL))
        fx.mission_calls = 2
        with fx.open() as session:
            self.assertEqual(session.mission(GOAL, focused=True), receipt(GOAL))
            self.assertEqual(session.calls, 2)
            with self.assertRaises(RuntimeError):
                session.mission(GOAL, focused=True)
        self.assertEqual(fx.missions, [dict(prompt=GOAL, checkEdits=1, focused=1)])
        self.assertIs(type(fx.missions[0]["focused"]), int)

    def test_ineligible_source_never_opens_a_model_session(self):
        with patch.object(develop, "Checkout") as checkout, patch.object(develop, "HexSession") as sessions:
            for source in ("", "雪" * 2800):
                checkout.return_value.sources.return_value = {FILE: source}
                with self.assertRaisesRegex(ValueError, "8192"):
                    develop.propose(None, None, [FILE], GOAL, "full", focused=True)
            sessions.assert_not_called()

    def test_stale_engine_cannot_downgrade_or_replay(self):
        fx = disposable.SessionTests()
        self.addCleanup(fx.doCleanups)
        fx.setUp()
        fx.receipt = raw(disposable.receipt(prompt=GOAL))
        with fx.open() as session:
            with self.assertRaises(RuntimeError):
                session.mission(GOAL, focused=True)
            with self.assertRaises(RuntimeError):
                session.mission(GOAL)
        self.assertEqual(fx.missions, [dict(prompt=GOAL, checkEdits=1, focused=1)])

    def test_confirmed_rejection_keeps_the_two_actual_worker_counts_private(self):
        fx = disposable.SessionTests()
        self.addCleanup(fx.doCleanups)
        fx.setUp()
        fx.fail_at = "exit"
        fx.mission_calls = 4
        fx.final_task = dict(receipt(GOAL, repairs=1)["task"], status="failed", completed=0, reviewState="rejected")
        with fx.open() as session, self.assertRaises(disposable.session.MissionRejected) as rejected:
            session.mission(GOAL, focused=True)
        self.assertEqual(rejected.exception.calls, 4)
        run = fx.root / "draft-sample"
        run.mkdir(mode=0o700)
        args = (run, "c" * 40, [FILE], fx.final_task, GOAL, 4)
        self.assertIsNone(failures.record_rejection(*args))
        self.assertIsNotNone(failures.record_rejection(*args, focused=True))
        record = json.loads((run / "failure.json").read_text())
        self.assertEqual((record["kind"], record["workerCalls"]), ("reviewer", [0, 0, 0, 2, 2]))
        self.assertNotIn("private", json.dumps(record))
        self.assertEqual(len(fx.missions), 1)

    def test_repair_and_metering_are_reconciled(self):
        for repairs, local, calls in ((0, False, 2), (1, True, 3), (1, False, 4)):
            expected = receipt(GOAL, repairs, local)
            confirmed = mission_receipt(raw(expected), GOAL, calls, focused=True)
            self.assertEqual(confirmed, expected)
            public = public_task(confirmed["task"])
            self.assertEqual(public["phases"], 1)
            self.assertEqual(public["dependencies"], [[]])
            self.assertEqual(public["workerCalls"], expected["task"]["workerCalls"])
            self.assertEqual(public["phaseUsage"], expected["task"]["phaseUsage"])
            self.assertFalse({"reviewNote", "outline", "prompt"} & public.keys())
            with self.assertRaises(RuntimeError):
                mission_receipt(raw(expected), GOAL, calls)

    def test_no_downgrades_forged_profiles_or_missing_approval(self):
        for changes in (dict(phases=True), dict(callLimit=16), dict(parallelism=2), dict(completed=0),
                        dict(reviewState="checking"), dict(repairs=1), dict(workerCalls=[0, 0, 0, 2, 0]),
                        dict(workerCalls=[0, 1, 0, 1, 0]), dict(workerCalls=[0, 0, 0, 1, True]),
                        dict(phaseUsage=[]), dict(dependencies=[]), dict(reportedTokens=22), dict(outline=[])):
            body = receipt(GOAL)
            body["task"].update(changes)
            with self.subTest(changes=changes), self.assertRaises(RuntimeError):
                mission_receipt(raw(body), GOAL, 2, focused=True)
        for field in ("workerCalls", "phaseUsage", "dependencies"):
            body = receipt(GOAL)
            del body["task"][field]
            with self.assertRaises(RuntimeError):
                mission_receipt(raw(body), GOAL, 2, focused=True)
        body = receipt(GOAL)
        body["reports"] *= 4
        for bad, calls in ((body, 2), (receipt(GOAL), 3), (disposable.receipt(prompt=GOAL), 5)):
            with self.assertRaises(RuntimeError):
                mission_receipt(raw(bad), GOAL, calls, focused=True)


class Bridge(unittest.TestCase):
    def setUp(self):
        self.fx = chat.Host()
        self.addCleanup(self.fx.doCleanups)
        self.fx.setUp()

    def begin(self):
        fx = self.fx
        fx.mission = fx.ask(start(fx.info(), focused=True))
        self.assertIs(fx.mission["focused"], True)
        self.assertIs(fx.payload["focused"], True)
        self.assertEqual(fx.status()["stage"], "starting")

    def test_only_exact_fitting_selection_and_explicit_boolean_can_launch(self):
        fx = self.fx
        self.assertEqual(fx.info()["focusBytes"], dict.fromkeys(FILES, 4096))
        for changes in (dict(focused=True, files=FILES), dict(focused=False), dict(focused=1), dict(focused="1")):
            fx.ask(start(fx.info(), **changes), fail=True)
        stale = fx.info()
        (fx.root / FILE).write_text("雪" * 2000)
        (fx.root / FILES[1]).write_text("")
        fx.git("commit", "-qam", "Larger")
        fx.ask(start(stale, focused=True), fail=True)
        size = develop.focus_bytes(FILE, 6000)
        self.assertEqual(fx.info()["focusBytes"], {FILE: size})
        for path, goal in ((FILE, "x" * (size - 2) + "雪"), (FILES[1], "a")):
            fx.ask(start(fx.info(), files=[path], input=goal, focused=True), fail=True)
        (fx.root / FILE).write_text("x" * 8200)
        fx.git("commit", "-qam", "Too large")
        self.assertNotIn("focusBytes", fx.info())
        fx.ask(start(fx.info(), focused=True), fail=True)
        fx.launch.assert_not_called()

    def run_worker(self, fail=False):
        fx = self.fx

        def check(root, path, run, mode, on_stage):
            self.assertEqual(mode, "full")
            for stage in ("setup", "proof", "tests"):
                on_stage(stage)
                state = fx.status()
                self.assertEqual((state["checkStage"], state["focused"]), (stage, True))
                self.assertNotIn("diff", state)
                if fail and stage == "proof":
                    raise RuntimeError("Proof failed")

        def mission(prompt, *, focused):
            self.assertIs(focused, True)
            self.assertEqual(prompt, develop.request(GOAL, {FILE: SOURCE}, True, focused=True))
            return mission_receipt(raw(receipt(prompt)), prompt, 2, focused=True)

        with patch.object(develop, "HexSession") as sessions, patch.object(develop, "verify", side_effect=check), \
                patch.object(sys, "stdout", io.StringIO()):
            model = sessions.return_value.__enter__.return_value
            model.calls = 2
            model.mission.side_effect = mission
            if fail:
                with self.assertRaisesRegex(RuntimeError, "Proof failed"):
                    chat_host.worker(fx.root, fx.run, io.BytesIO(raw(fx.payload)))
            else:
                chat_host.worker(fx.root, fx.run, io.BytesIO(raw(fx.payload)))
            if "recheckOf" in fx.payload:
                sessions.assert_not_called()
            else:
                model.mission.assert_called_once()
            model.ask.assert_not_called()
        fx.proc.poll.return_value = int(fail)
        return fx.status()

    def restore(self):
        fx = self.fx
        fx.host = chat_host.Host(fx.root, TENANT, FILES.copy())
        fx.host.bind(PAIR)
        state = fx.info()["current"]
        self.assertIs(state["focused"], True)
        self.assertTrue(state["restored"])
        fx.mission = state
        return state

    def test_checkpoint_retry_and_restart_keep_profile_and_usage(self):
        fx = self.fx
        self.begin()
        stopped = self.run_worker(fail=True)
        self.assertTrue(stopped["canRecheck"])
        saved = recovery.load_at(fx.run.parent, fx.run.name)
        self.assertTrue(saved.focused)
        with patch.object(recovery, "load", return_value=saved), self.assertRaisesRegex(ValueError, "watch-chat"):
            develop.recheck(fx.root, fx.run, fx.run.name, watch_chat=True)
        recovered = self.restore()
        self.assertEqual(recovered["task"], stopped["task"])
        fx.mission = fx.ask(dict(op="developRecheck", id=CHAT, run=recovered["run"], confirmed=True))
        self.assertIs(fx.mission["focused"], True)
        self.assertIs(fx.payload["focused"], True)
        ready = self.run_worker()
        self.assertEqual(ready["stage"], "ready")
        self.assertEqual(ready["task"], stopped["task"])
        self.assertIn("2 provider calls", ready["pr"])
        self.assertIn("| Implementer | 1 | 2 |", ready["pr"])
        self.assertIn("| Reviewer | 1 | 2 |", ready["pr"])
        self.assertNotIn("Planner", ready["pr"])
        self.assertNotIn("four reports", ready["pr"])
        self.assertNotIn("private", json.dumps(ready))
        self.assertEqual(self.restore()["pr"], ready["pr"])

    def test_watched_cli_recheck_keeps_the_review_and_never_asks_for_reports(self):
        root = self.fx.root
        original = root / "build/develop/draft-first"
        original.mkdir(mode=0o700, parents=True)
        retry = original.with_name("draft-again")
        retry.mkdir(mode=0o700)
        with patch.object(develop, "HexSession") as sessions, patch.object(develop, "verify") as verify, \
                patch.object(sys, "stdout", io.StringIO()):
            model = sessions.return_value.__enter__.return_value
            model.calls = 2
            model.mission.return_value = receipt(develop.request(GOAL, {FILE: SOURCE}, True, focused=True))
            verify.side_effect = RuntimeError("Proof failed")
            with self.assertRaisesRegex(RuntimeError, "Proof failed"):
                develop.propose(root, original, [FILE], GOAL, "full", focused=True, watch=True)
            verify.side_effect = None
            develop.recheck(root, retry, original.name, watch=True)
            sessions.assert_called_once()
            model.mission.assert_called_once()
            self.assertEqual([call.args[-1] for call in verify.call_args_list], ["full", "full"])
        first, last = [json.loads((folder / "progress.json").read_bytes()) for folder in (original, retry)]
        self.assertEqual((first["stage"], last["stage"], last["recheckOf"]), ("stopped", "ready", original.name))
        self.assertEqual(first["task"], last["task"])
        self.assertEqual(first["diff"], last["diff"])
        for state in (first, last):
            self.assertIs(state["focused"], True)
            self.assertEqual(state["task"]["workerCalls"], [0, 0, 0, 1, 1])
            self.assertNotIn("chat", state)

    def test_a_focused_result_cannot_be_relabelled(self):
        fx = self.fx
        self.begin()
        self.assertEqual(self.run_worker()["stage"], "ready")
        path = fx.run / "progress.json"
        data = json.loads(path.read_text())
        del data["focused"]
        path.write_text(json.dumps(data))
        fx.host = chat_host.Host(fx.root, TENANT, FILES.copy())
        fx.host.bind(PAIR)
        self.assertIsNone(fx.info()["current"])


if __name__ == "__main__":
    unittest.main()

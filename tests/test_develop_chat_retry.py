"""Recheck a private reviewed mission without a provider, Git process or Docker."""

import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
import chat_host
import checkout
import develop
import recovery
from artifacts import save_private
from progress import Progress, public_task
from session import mission_receipt

BASE = "c" * 40
TIP = "b" * 40
PAIR = "a" * 32
TENANT = "demo-one"
CHAT = "notes_2"
FILE = "src/review.rt"
GOAL = "Fix the counter ✓"
SOURCE = "one\n"
DIFF = "diff --git a/src/review.rt b/src/review.rt\n@@ -1 +1 @@\n-one\n+two\n"
PROPOSAL = dict(title="Change sample ✓", summary="For review.",
                edits=[dict(path=FILE, old="one", input="two")])


def usage(calls, metered, tokens):
    return dict(callsUsed=calls, meteredCalls=metered, reportedTokens=tokens)


def approved(*, workers=False):
    task = dict(id="mission", runId="a1" * 16, prompt=develop.request(GOAL, {FILE: SOURCE}, True),
                status="completed", phases=4, completed=4, callLimit=16, callsUsed=5, workerCalls=[1] * 5,
                parallelism=2, reviewState="approved", reviewNote="private", repairs=0)
    if workers:
        rows = [usage(1, 1, 20), usage(1, 0, 0), usage(1, 1, 0), usage(1, 1, 1234), usage(1, 0, 0)]
        task.update(workerUsage=rows, phaseUsage=[*rows[:3], usage(2, 1, 1234)],
                    meteredCalls=3, reportedTokens=1254)
    return dict(task=task, reports=["private"] * 3 + [json.dumps(PROPOSAL)],
                sourceCheck=dict(repaired=False, edits=[dict(path=FILE, start=0, end=3, line=1)]))


class Candidate:
    def __init__(self, root, run, files):
        self.base = BASE
        self.branch = "hex/" + run.name
        self.files = files
        self.path = run / "checkout"
        (self.path / ".git").mkdir(parents=True)

    def check_base(self):
        pass

    def sources(self):
        return {FILE: SOURCE}

    def apply(self, edits):
        if checkout._changes(self.sources(), edits) != {FILE: "two\n"}:
            raise ValueError("Wrong edits.")

    def diff(self):
        return DIFF

    def commit(self, title):
        if title != PROPOSAL["title"]:
            raise ValueError("Different title.")
        return TIP


class Retry(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.head = BASE
        self.replace(chat_host, "_head", side_effect=lambda path: self.head if path == self.root else TIP)
        self.replace(chat_host, "_git", side_effect=self.git)
        self.replace(checkout, "_head", side_effect=lambda path: self.head)
        self.replace(checkout, "_git", side_effect=self.git)
        self.replace(develop, "Checkout", Candidate)
        self.provider = self.replace(develop, "HexSession", side_effect=AssertionError("Unexpected provider"))
        self.propose = self.replace(develop, "propose", side_effect=AssertionError("Unexpected proposal"))
        self.verify = self.replace(develop, "verify", side_effect=self.check)
        self.launch = self.replace(chat_host, "Popen", side_effect=self.child)
        self.replace(sys, "stdout", io.StringIO())
        self.host = chat_host.Host(self.root, TENANT, [FILE])
        self.host.bind(PAIR)
        self.n = 0
        info = self.ask(dict(op="developInfo", id=CHAT))
        self.current = self.ask(dict(op="developStart", id=CHAT, input=GOAL, files=[FILE],
                                     token=info["token"], base=BASE, confirmed=True))
        self.original = self.run
        self.failing = None

    def tearDown(self):
        self.provider.assert_not_called()
        self.propose.assert_not_called()

    def replace(self, module, name, *args, **kwargs):
        change = patch.object(module, name, *args, **kwargs)
        self.addCleanup(change.stop)
        return change.start()

    def git(self, path, op, *args):
        if op == "ls-tree":
            return f"100644 blob {BASE} 4\t{FILE}\0".encode()
        if op == "symbolic-ref":
            return ("refs/heads/hex/" + path.parent.name + "\n").encode()
        if op == "cat-file" and args[0] == "commit":
            return ("parent " + BASE + "\n\n" + PROPOSAL["title"] + "\n").encode()
        if op == "cat-file" and args[0] == "blob":
            return (SOURCE if args[1].startswith(BASE + ":") else "two\n").encode()
        if op == "diff":
            return (FILE + "\0" if "--name-only" in args else DIFF).encode()
        self.fail(f"Unexpected Git call: {op}")

    def child(self, command, **options):
        self.run = Path(options["cwd"])
        self.assertEqual(self.run.parent, self.root / "build/chat-develop" / TENANT)
        self.payload = options["stdin"].read()
        self.proc = Mock()
        self.proc.poll.return_value = None
        return self.proc

    def ask(self, request, *, fail=False):
        self.n += 1
        reply = self.host.handle(dict(pair=PAIR, tenant=TENANT, seq=f"{self.n:032x}",
                                      expires=9_000_000_000_000, request=request))
        key = "error" if fail else "data"
        self.assertIn(key, reply)
        return reply[key]

    def status(self, stop=False):
        return self.ask(dict(op="developStop" if stop else "developStatus", id=CHAT, run=self.current["run"]))

    def fail_original(self, stage="proof", *, workers=False):
        receipt = approved(workers=workers)
        evidence = recovery.Evidence(self.run, receipt, receipt["reports"][-1], 5)
        evidence.checkpoint(Candidate(self.root, self.run, [FILE]), GOAL, DIFF)
        with Progress(self.run, GOAL, [FILE], BASE, "full") as progress:
            progress.approved(receipt)
            progress.update("verifying", title=PROPOSAL["title"], summary=PROPOSAL["summary"], diff=DIFF)
            progress.checking(stage)
            progress.update("stopped", retryDraft=self.run.name)
        self.proc.poll.return_value = 1

    def request(self, **changes):
        request = dict(op="developRecheck", id=CHAT, run=self.current["run"], confirmed=True)
        return {**request, **changes}

    def retry(self):
        previous = self.request()
        self.current = self.ask(previous)
        self.assertTrue(self.current["recheck"])
        self.assertEqual(self.current["stage"], "starting")
        self.assertRegex(self.current["run"], r"^[a-f0-9]{32}$")
        self.assertNotEqual(self.current["run"], previous["run"])
        self.assertNotIn("canRecheck", self.current)
        self.assertNotEqual(self.run, self.original)
        self.ask(previous, fail=True)

    def check(self, root, checkout_path, run, mode, on_stage):
        self.assertEqual((root, checkout_path, run, mode), (self.root, self.run / "checkout", self.run, "full"))
        for stage in ("setup", "proof", "tests"):
            on_stage(stage)
            state = self.status()
            self.assertEqual((state["stage"], state["checkStage"]), ("verifying", stage))
            self.assertTrue(state["recheck"])
            self.assertFalse({"diff", "pr", "canRecheck", "revision", "branch"} & state.keys())
            if stage == self.failing:
                raise RuntimeError("private failure")

    def worker(self):
        chat_host.worker(self.root, self.run, io.BytesIO(self.payload))

    def test_worker_usage_survives_retry_and_is_shown_only_for_reported_roles(self):
        self.fail_original(workers=True)
        task = self.status()["task"]
        self.assertEqual(task["workerUsage"], approved(workers=True)["task"]["workerUsage"])
        self.retry()
        self.worker()
        self.proc.poll.return_value = 0
        ready = self.status()
        self.assertEqual(ready["stage"], "ready")
        self.assertEqual(ready["task"], task)
        self.assertIn("| Implementer | 1 | 2 | 1 / 1 | 1,234 |", ready["pr"])
        self.assertIn("| Reviewer | 1 | 2 | 0 / 1 | Unreported |", ready["pr"])
        self.assertIn("| Boundary researcher | 1 | 4 | 1 / 1 | 0 |", ready["pr"])
        self.assertIn("| Implementation + review | 1 / 2 | 1,234 |", ready["pr"])
        self.host = chat_host.Host(self.root, TENANT, [FILE])
        self.host.bind("b" * 32)
        restored = self.host.handle(dict(pair="b" * 32, tenant=TENANT, seq="c" * 32,
                                         expires=9_000_000_000_000, request=dict(op="developInfo", id=CHAT)))
        self.assertEqual(restored["data"]["current"]["task"], task)
        self.assertEqual(restored["data"]["current"]["pr"], ready["pr"])

    def test_worker_token_limit_applies_per_metered_call_even_if_the_phase_total_fits(self):
        body = approved(workers=True)
        task = body["task"]
        maximum = 2**32 - 1
        task.update(meteredCalls=4, reportedTokens=maximum + 21)
        task["phaseUsage"][-1] = usage(2, 2, maximum + 1)
        task["workerUsage"][-2:] = [usage(1, 1, maximum), usage(1, 1, 1)]
        self.assertEqual(mission_receipt(json.dumps(body).encode(), task["prompt"], 5), body)
        task["workerUsage"][-2:] = [usage(1, 1, maximum + 1), usage(1, 1, 0)]
        with self.assertRaises(RuntimeError):
            mission_receipt(json.dumps(body).encode(), task["prompt"], 5)

    def test_older_receipts_keep_the_original_tables_without_inventing_worker_tokens(self):
        body = approved(workers=True)
        task = body["task"]
        del task["workerUsage"]
        self.assertEqual(mission_receipt(json.dumps(body).encode(), task["prompt"], 5), body)
        self.assertNotIn("workerUsage", public_task(task))
        self.assertEqual(develop._worker_usage(task), """| Role | Calls used | Limit |
| --- | ---: | ---: |
| Planner | 1 | 4 |
| Source researcher | 1 | 4 |
| Boundary researcher | 1 | 4 |
| Implementer | 1 | 2 |
| Reviewer | 1 | 2 |

| Phase | Metered calls | Reported tokens |
| --- | ---: | ---: |
| Planning | 1 / 1 | 20 |
| Source research | 0 / 1 | Unreported |
| Boundary research | 1 / 1 | 0 |
| Implementation + review | 1 / 2 | 1,234 |
| Total | 3 / 5 | 1,254 |""")

    def test_retry_rejects_even_numerically_equal_boolean_worker_counters(self):
        self.fail_original(workers=True)
        path = self.run / "progress.json"
        data = json.loads(path.read_text())
        data["task"]["workerUsage"][0]["callsUsed"] = True
        save_private(path, json.dumps(data).encode())
        state = self.status()
        self.assertNotIn("workerUsage", state["task"])
        self.assertNotIn("canRecheck", state)
        self.ask(self.request(), fail=True)
        self.verify.assert_not_called()

    def test_worker_rows_must_match_each_phase_and_the_final_pair(self):
        body = approved(workers=True)
        task = body["task"]
        rows = task["workerUsage"]
        for invalid in (
            None, {}, rows[:4], [*rows, rows[0]], [None, *rows[1:]], [dict(rows[0], note="private"), *rows[1:]],
            [{"callsUsed": 1, "meteredCalls": 1}, *rows[1:]], [dict(rows[0], callsUsed=True), *rows[1:]],
            [dict(rows[0], meteredCalls=1.0), *rows[1:]], [dict(rows[0], reportedTokens=20.0), *rows[1:]],
            [rows[1], rows[0], *rows[2:]], [rows[2], rows[1], rows[0], *rows[3:]],
            [*rows[:3], usage(2, 1, 1234), usage(0, 0, 0)], [*rows[:3], usage(1, 1, 1233), rows[4]],
            [*rows[:3], usage(1, 1, 1234), usage(1, 1, 0)], [*rows[:3], usage(1, 1, 1233), usage(1, 0, 1)],
            [*rows[:3], usage(1, 2, 1234), usage(1, -1, 0)],
        ):
            bad = dict(task, workerUsage=invalid)
            with self.subTest(invalid=invalid):
                with self.assertRaises(RuntimeError):
                    mission_receipt(json.dumps(dict(body, task=bad)).encode(), task["prompt"], 5)
                self.assertFalse({"workerCalls", "workerUsage", "phaseUsage"} & public_task(bad).keys())
        for missing in ({"workerCalls"}, {"phaseUsage"}, {"workerCalls", "phaseUsage"}):
            bad = {k: v for k, v in task.items() if k not in missing}
            with self.subTest(missing=missing), self.assertRaises(RuntimeError):
                mission_receipt(json.dumps(dict(body, task=bad)).encode(), task["prompt"], 5)

    def test_confirmed_proof_memory_failure_keeps_the_review_and_never_resubmits(self):
        self.fail_original()
        self.assertNotIn("proofMemory", self.status())
        self.retry()

        def exhausted(*args, on_stage):
            on_stage("proof")
            raise develop.ProofMemoryError("private diagnostic")

        self.verify.side_effect = exhausted
        with self.assertRaises(RuntimeError):
            self.worker()
        self.assertNotIn("proofMemory", self.status())
        self.proc.poll.return_value = 1
        failed = self.status()
        self.assertEqual((failed["reason"], failed["canRecheck"], failed["proofMemory"]), ("proof", True, True))
        self.assertNotIn("private", json.dumps(failed))
        self.assertFalse({"diff", "pr", "revision", "branch"} & failed.keys())
        self.assertEqual(self.launch.call_count, 2)
        self.retry()
        self.assertNotIn("proofMemory", self.current)
        self.verify.side_effect = self.check
        self.worker()
        self.proc.poll.return_value = 0
        done = self.status()
        self.assertEqual(done["stage"], "ready")
        self.assertNotIn("proofMemory", done)

    def test_explicit_recheck_preserves_original_across_failures_and_verified_release(self):
        self.fail_original("setup")
        original = {p.name: p.read_bytes() for p in self.original.iterdir() if p.is_file()}
        for failed, upcoming in (("setup", "proof"), ("proof", "tests"), ("tests", None)):
            state = self.status()
            self.assertEqual((state["reason"], state["canRecheck"]), (failed, True))
            self.assertNotIn("private", json.dumps(state))
            self.assertTrue(self.ask(dict(op="developInfo", id=CHAT))["current"]["canRecheck"])
            self.retry()
            self.failing = upcoming
            if upcoming:
                with self.assertRaises(RuntimeError):
                    self.worker()
            else:
                self.worker()
            self.assertNotIn("pr", self.status())
            self.proc.poll.return_value = 1 if upcoming else 0
            self.assertEqual(json.loads((self.run / "progress.json").read_text())["recheckOf"], self.original.name)
        done = self.status()
        self.assertEqual((done["stage"], done["revision"], done["diff"]), ("ready", TIP, DIFF))
        self.assertEqual(done["pr"], (self.run / "PR.md").read_text())
        self.assertIn("no new model calls", done["pr"])
        self.assertIn(self.original.name, done["pr"])
        self.assertNotIn("canRecheck", done)
        self.ask(self.request(), fail=True)
        self.assertEqual(original, {p.name: p.read_bytes() for p in self.original.iterdir() if p.is_file()})
        self.assertEqual((self.verify.call_count, self.launch.call_count), (3, 4))
        with self.assertRaises(ValueError):
            recovery.load(self.root, self.original.name)

    def test_only_a_new_start_accepts_explicit_codex_without_forwarding_it(self):
        self.fail_original()
        self.ask(dict(op="developInfo", id=CHAT, provider="codex"), fail=True)
        for op in ("developStatus", "developStop"):
            self.ask(dict(op=op, id=CHAT, run=self.current["run"], provider="codex"), fail=True)
        self.ask(self.request(provider="codex"), fail=True)
        self.assertTrue(self.status()["canRecheck"])
        for mode in ({}, dict(focused=True)):
            info = self.ask(dict(op="developInfo", id=CHAT))
            start = dict(op="developStart", id=CHAT, input=GOAL, files=[FILE],
                         token=info["token"], base=BASE, confirmed=True, **mode)
            for value in ("local", "Codex", "", None, True, 1, ["codex"], {"id": "codex"}):
                self.ask(dict(start, provider=value), fail=True)
            request = dict(start, provider="codex")
            self.ask(dict(request, extra=True), fail=True)
            mission = self.ask(request)
            self.assertEqual(mission, dict(run=info["token"], base=BASE, files=[FILE],
                                           goal=GOAL, stage="starting", **mode))
            self.assertEqual(json.loads(self.payload), dict(tenant=TENANT, goal=GOAL, files=[FILE], base=BASE, **mode))
            self.proc.poll.return_value = 1
            self.ask(request, fail=True)
        self.assertEqual(self.launch.call_count, 3)

    def test_requires_current_chat_run_explicit_confirmation_and_no_extras(self):
        self.ask(self.request(), fail=True)
        self.fail_original()
        for change in (dict(id="other"), dict(run="f" * 32), dict(confirmed=1), dict(confirmed=False),
                       dict(files=[FILE]), dict(input=GOAL), dict(token="f" * 32), dict(draft=self.run.name),
                       dict(base=BASE), dict(tenant=TENANT)):
            self.ask(self.request(**change), fail=True)
        self.assertIsNone(self.ask(dict(op="developInfo", id="other"))["current"])
        self.assertTrue(self.status()["canRecheck"])
        self.launch.assert_called_once()

    def test_no_retry_after_cancellation_or_nonverification_failure(self):
        self.status(stop=True)
        self.fail_original()
        self.assertEqual(self.status()["reason"], "cancelled")
        self.assertNotIn("canRecheck", self.status())
        self.ask(self.request(), fail=True)

    def test_unrelated_stage_never_qualifies(self):
        self.fail_original("interface")
        self.assertNotIn("canRecheck", self.status())
        self.ask(self.request(), fail=True)

    def test_head_permissions_and_current_allowlist_rechecked_at_confirmation(self):
        self.fail_original()
        self.assertTrue(self.status()["canRecheck"])
        self.head = TIP
        self.ask(self.request(), fail=True)
        self.assertNotIn("canRecheck", self.status())
        self.head = BASE
        self.host.files = ("src/other.rt",)
        self.ask(self.request(), fail=True)
        self.assertNotIn("canRecheck", self.status())
        self.host.files = (FILE,)
        self.original.chmod(0o755)
        self.ask(self.request(), fail=True)
        self.assertNotIn("canRecheck", self.status())
        self.launch.assert_called_once()

    def test_mixed_or_replaced_records_fail_closed_after_offer(self):
        self.fail_original()
        self.assertTrue(self.status()["canRecheck"])
        for name in ("change.diff", "response.json", "mission.json", "recheck.json", "progress.json"):
            with self.subTest(name=name):
                path = self.original / name
                raw = path.read_bytes()
                save_private(path, b"{}")
                self.assertNotIn("canRecheck", self.status())
                self.ask(self.request(), fail=True)
                save_private(path, raw)
        self.launch.assert_called_once()

    def test_modified_checkpoint_after_dispatch_prevents_verification(self):
        self.fail_original()
        self.retry()
        save_private(self.original / "response.json", b"{}")
        with self.assertRaises(ValueError):
            self.worker()
        self.verify.assert_not_called()

    def test_retry_release_requires_the_original_identity(self):
        self.fail_original()
        self.retry()
        self.worker()
        data = json.loads((self.run / "progress.json").read_bytes())
        data["recheckOf"] = "draft-other"
        save_private(self.run / "progress.json", json.dumps(data).encode())
        self.proc.poll.return_value = 0
        result = self.status()
        self.assertEqual(result["stage"], "stopped")
        self.assertFalse({"pr", "diff", "canRecheck"} & result.keys())

    def test_release_checks_both_generations_after_verification(self):
        self.fail_original()
        self.retry()
        self.worker()
        self.proc.poll.return_value = 0
        job = self.host.job
        for folder, name in ((self.original, "mission.json"), (self.original, "progress.json"),
                             (self.run, "mission.json"), (self.run, "PR.md"), (self.run, "change.diff")):
            with self.subTest(folder=folder.name, name=name):
                path = folder / name
                raw = path.read_bytes()
                save_private(path, raw + b"\n" if name != "progress.json" else b"{}")
                with patch.object(job, "result", None):
                    result = self.status()
                self.assertEqual(result["stage"], "stopped")
                self.assertFalse({"pr", "diff", "canRecheck", "revision"} & result.keys())
                save_private(path, raw)
        self.assertEqual(self.status()["stage"], "ready")

    def test_a_resealed_different_mission_cannot_replace_the_offered_approval(self):
        self.fail_original()
        self.assertTrue(self.status()["canRecheck"])
        receipt = approved()
        receipt["task"]["runId"] = "ee" * 16
        evidence = recovery.Evidence(self.original, receipt, receipt["reports"][-1], 5)
        candidate = Mock(base=BASE, files=[FILE])
        evidence.checkpoint(candidate, GOAL, DIFF)
        self.assertNotIn("canRecheck", self.status())
        self.ask(self.request(), fail=True)
        self.launch.assert_called_once()

    def test_replay_during_an_active_retry_and_after_cancellation(self):
        self.fail_original()
        self.retry()
        self.ask(self.request(), fail=True)
        self.status(stop=True)
        self.proc.poll.return_value = 130
        self.assertEqual(self.status()["reason"], "cancelled")
        self.assertTrue(self.status()["recheck"])
        self.assertNotIn("canRecheck", self.status())
        self.ask(self.request(), fail=True)
        self.assertEqual(self.launch.call_count, 2)

    def test_ambiguous_spawn_cannot_replay_confirmation(self):
        self.fail_original()
        self.launch.side_effect = OSError("private")
        old = self.request()
        self.ask(old, fail=True)
        self.ask(old, fail=True)
        self.assertEqual(self.launch.call_count, 2)


if __name__ == "__main__":
    unittest.main()

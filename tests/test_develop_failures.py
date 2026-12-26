"""Local rejection evidence never contains draft text or activates another run."""

import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
from failures import record_rejection


BASE = "d1" * 20
FILES = ["src/private_name.rt", "src/tasks/plan.rt"]
PROMPT = "Private prompt and selected source"
NOTE = "REVISE\nSource check failed. Echo the prompt!"


def rejection(run_id="a", reviews=0):
    calls = 5 + reviews
    return dict(id="mission", runId=run_id * 32, prompt=PROMPT, status="failed", phases=4,
                completed=3, parallelism=2, callLimit=16, callsUsed=calls, repairs=1,
                workerCalls=[1, 1, 1, 2, reviews], meteredCalls=calls, reportedTokens=42,
                reviewState="rejected", reviewNote=NOTE, reviewKey="b3" * 16,
                updated=1800000000000, error="Private error", outline=["Hidden"] * 4,
                dependencies=[[], [1], [1], [1, 2, 3]])


class Failures(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def draft(self, name):
        run = self.root / ("draft-" + name)
        run.mkdir(mode=0o700)
        return run

    def record(self, run, task, base=BASE, files=FILES):
        return record_rejection(run, base, files, task, PROMPT, task["callsUsed"])

    def test_only_confirmed_counts_determine_the_reason_and_advice(self):
        for reviews, kind, advice in ((0, "source", "excerpt"), (1, "mixed", "both orders"),
                                      (2, "reviewer", "feedback")):
            with self.subTest(kind=kind):
                first, second = self.draft(kind), self.draft(kind + "-again")
                task = rejection("abc"[reviews], reviews)
                initial = self.record(first, task)
                self.assertIn("failure.json", initial)
                self.assertNotIn("tests/", initial)
                repeat = self.record(second, rejection("def"[reviews], reviews), files=FILES[::-1])
                self.assertIn("tests/develop_mission.py", repeat)
                self.assertIn(advice, repeat.lower())
                for run in (first, second):
                    self.assertIn(f"{run.name}/failure.json", repeat)
                    path = run / "failure.json"
                    raw = path.read_text()
                    self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                    self.assertLess(len(raw), 1024)
                    saved = json.loads(raw)
                    self.assertEqual(set(saved), {"version", "scope", "runId", "kind", "callsUsed", "workerCalls"})
                    self.assertRegex(saved["scope"], r"^[0-9a-f]{64}$")
                    self.assertEqual(saved["kind"], kind)
                    self.assertEqual(saved["workerCalls"], task["workerCalls"])
                    self.assertEqual(saved["callsUsed"], task["callsUsed"])
                    for secret in (BASE, *FILES, PROMPT, "Source check failed", "Private error",
                                   "Hidden", task["reviewKey"], str(self.root)):
                        self.assertNotIn(secret, raw + initial + repeat)

    def test_requires_distinct_missions_same_revision_same_file_set_and_same_kind(self):
        first = self.draft("first")
        self.assertIsNotNone(self.record(first, rejection()))
        original = (first / "failure.json").read_bytes()
        self.assertIsNone(self.record(first, rejection("b")))
        self.assertEqual((first / "failure.json").read_bytes(), original)
        duplicate = self.draft("duplicate")
        self.assertIsNone(self.record(duplicate, rejection()))
        self.assertFalse((duplicate / "failure.json").exists())
        self.assertNotIn("tests/", self.record(self.draft("base"), rejection("c"), base="0" * 64))
        self.assertNotIn("tests/", self.record(self.draft("subset"), rejection("d"), files=FILES[:1]))
        self.assertNotIn("tests/", self.record(self.draft("kind"), rejection("e", 1)))
        full = dict(rejection("f", 2), callsUsed=16, workerCalls=[4, 4, 4, 2, 2])
        self.assertIsNotNone(self.record(self.draft("full"), full))

    def test_uncertain_wrong_or_nonterminal_receipts_never_create_evidence(self):
        run = self.draft("invalid")
        task = rejection()
        for change in (dict(id="other"), dict(prompt="other"), dict(status="stopped"), dict(reviewState="approved"),
                       dict(runId="bad"), dict(phases=3), dict(completed=4), dict(completed=3.0),
                       dict(repairs=0), dict(repairs=True), dict(callLimit=17), dict(parallelism=1),
                       dict(callsUsed=5.0), dict(reviewDraft="private"), dict(staged=1),
                       dict(meteredCalls=6), dict(meteredCalls=True), dict(reportedTokens=-1),
                       dict(reportedTokens=5 * 2**32), dict(workerCalls=[1, 1, 1, 2, True]),
                       dict(workerCalls=[0, 2, 1, 2, 0]), dict(workerCalls=[1, 1, 1, 1, 1]),
                       dict(workerCalls=[1, 1, 1, 2, 1]), dict(workerCalls=[1, 5, 1, 2, 0], callsUsed=9),
                       dict(workerCalls=[1, 1, 1, 2, 3], callsUsed=8)):
            with self.subTest(change=change):
                self.assertIsNone(self.record(run, dict(task, **change)))
        for key in ("workerCalls", "runId", "meteredCalls", "reportedTokens"):
            self.assertIsNone(self.record(run, {k: v for k, v in task.items() if k != key}))
        for calls in (True, 5.0, 6):
            self.assertIsNone(record_rejection(run, BASE, FILES, task, PROMPT, calls))
        self.assertIsNone(self.record(run, task, base="main"))
        for files in ([], FILES * 2, ["../other.rt"]):
            self.assertIsNone(self.record(run, task, files=files))
        self.assertEqual(list(run.iterdir()), [])

    def test_links_and_nonregular_or_public_records_do_not_count(self):
        seed = self.draft("seed")
        self.record(seed, rejection())
        hidden = self.root / "other"
        seed.rename(hidden)
        path = hidden / "failure.json"
        seed.symlink_to(hidden, target_is_directory=True)
        self.assertIsNone(self.record(seed, rejection("b")))
        alias = self.root / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        current = self.draft("current")
        self.assertIsNone(self.record(alias / current.name, rejection("c")))
        linked = self.draft("linked")
        (linked / "failure.json").symlink_to(path)
        self.assertIsNone(self.record(linked, rejection("d")))
        os.link(path, self.draft("hard") / "failure.json")
        os.mkfifo(self.draft("fifo") / "failure.json")
        (self.draft("directory") / "failure.json").mkdir()
        public = self.draft("public") / "failure.json"
        public.write_bytes(path.read_bytes())
        public.chmod(0o644)
        self.assertNotIn("tests/", self.record(current, rejection("e")))
        self.assertEqual(json.loads(path.read_bytes())["runId"], "a" * 32)

    def test_history_must_match_the_private_format_and_reconcile_its_counters(self):
        seed = self.draft("old")
        self.record(seed, rejection())
        path = seed / "failure.json"
        raw = path.read_text()
        data = json.loads(raw)
        def encoded(**fields):
            return json.dumps(dict(data, **fields), sort_keys=True, separators=(",", ":")) + "\n"

        self.assertEqual(raw, encoded())
        for i, bad in enumerate(("{", raw + " " * 2048, '{"version":1,' + raw[1:],
                                 encoded(version=True), encoded(callsUsed=6),
                                 encoded(workerCalls=[1, 1, 1, 1, 1]),
                                 encoded(workerCalls=[1, 1, 1, 2, 1], callsUsed=6),
                                 encoded(prompt=NOTE), encoded(runId=NOTE))):
            with self.subTest(index=i):
                path.write_text(bad)
                current = self.draft(f"new-{i}")
                self.assertNotIn("tests/", self.record(current, rejection("b")))
                (current / "failure.json").unlink()


if __name__ == "__main__":
    unittest.main()

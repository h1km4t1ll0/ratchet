"""Keep rejection metadata separate from optional, private reviewer feedback."""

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
FEEDBACK = "Private objection about empty input. Check “before” and “after”."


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

    def record(self, run, task, base=BASE, files=FILES, **options):
        return record_rejection(run, base, files, task, PROMPT, task["callsUsed"], **options)

    def assert_metadata(self, run, task, message):
        self.assertIn(f"{run.name}/failure.json", message)
        raw = (run / "failure.json").read_text()
        data = json.loads(raw)
        self.assertEqual(set(data), {"version", "scope", "runId", "kind", "callsUsed", "workerCalls"})
        self.assertEqual((data["runId"], data["kind"]), (task["runId"], "reviewer"))
        for secret in ("Private objection", task["error"], task["reviewKey"], PROMPT, *FILES):
            self.assertNotIn(secret, raw + message)

    def test_feedback_requires_explicit_opt_in_even_for_a_valid_final_note(self):
        run = self.draft("default")
        task = dict(rejection("a", 2), reviewNote=FEEDBACK)
        self.assert_metadata(run, task, self.record(run, task))
        self.assertEqual(list(run.iterdir()), [run / "failure.json"])

    def test_phase_usage_is_checked_but_never_copied_into_failure_metadata(self):
        run = self.draft("metered")
        usage = [dict(callsUsed=n, meteredCalls=n, reportedTokens=n * 6) for n in (1, 1, 1, 4)]
        task = dict(rejection("a", 2), phaseUsage=usage, reviewNote=FEEDBACK)
        invalid = dict(task, phaseUsage=[*usage[:3], dict(usage[3], reportedTokens=23)])
        self.assertIsNone(self.record(run, invalid, save_feedback=True))
        self.assertEqual(list(run.iterdir()), [])
        self.assert_metadata(run, task, self.record(run, task))

    def test_rejection_checks_worker_usage_without_copying_it_into_failure_metadata(self):
        run = self.draft("workers")
        rows = [dict(callsUsed=n, meteredCalls=n, reportedTokens=n * 6) for n in (1, 1, 1, 2, 2)]
        phases = [*rows[:3], dict(callsUsed=4, meteredCalls=4, reportedTokens=24)]
        task = dict(rejection("a", 2), phaseUsage=phases, workerUsage=rows, reviewNote=FEEDBACK)
        bad = dict(task, workerUsage=[*rows[:4], dict(rows[-1], reportedTokens=11)])
        self.assertIsNone(self.record(run, bad, save_feedback=True))
        self.assertEqual(list(run.iterdir()), [])
        self.assert_metadata(run, task, self.record(run, task))

    def test_opt_in_retains_only_the_final_note_and_identity_in_a_private_file(self):
        for i, note in enumerate((FEEDBACK, "é" * 256)):
            with self.subTest(size=len(note.encode())):
                run = self.draft(f"opted-in-{i}")
                task = dict(rejection("ab"[i], 2), reviewNote=note)
                message = self.record(run, task, save_feedback=True)
                self.assert_metadata(run, task, message)
                self.assertNotIn(note, message)
                self.assertEqual({p.name for p in run.iterdir()}, {"failure.json", "feedback.json"})
                path = run / "feedback.json"
                info = path.lstat()
                self.assertTrue(stat.S_ISREG(info.st_mode))
                self.assertEqual((stat.S_IMODE(info.st_mode), info.st_nlink), (0o600, 1))
                saved = json.loads(path.read_bytes())
                self.assertEqual(saved, dict(version=1, runId=task["runId"], note=note))
                self.assertIs(type(saved["version"]), int)

    def test_local_rejection_can_preserve_a_printable_source_check_note(self):
        for reviews, kind in ((0, "source"), (1, "mixed")):
            run = self.draft(kind)
            note = "Source check failed. The excerpt at byte 1\u202f000 is ambiguous."
            task = dict(rejection("ab"[reviews], reviews), reviewNote=note)
            result = self.record(run, task, save_feedback=True)
            self.assertNotIn(note, result)
            self.assertEqual(json.loads((run / "failure.json").read_bytes())["kind"], kind)
            self.assertEqual(json.loads((run / "feedback.json").read_bytes())["note"], note)

    def test_unusable_feedback_preserves_the_metadata_and_private_diagnostic(self):
        run = self.draft("no-note")
        task = rejection("a", 2)
        del task["reviewNote"]
        self.assert_metadata(run, task, self.record(run, task, save_feedback=True))
        self.assertFalse((run / "feedback.json").exists())
        invalid = [None, True, 7, [], {}, "", "  ", "\u2003", "é" * 256 + "x", "x" * 513]
        for char in ("\0", "\t", "\n", "\r", "\x1b", "\x1f", "\x7f", "\x85", "\u2028", "\u2029",
                     "\u061c", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e",
                     "\u2066", "\u2067", "\u2068", "\u2069", "\ud800"):
            invalid.append("Private objection" + char + "hidden text")
        for i, note in enumerate(invalid):
            with self.subTest(index=i):
                run = self.draft(f"invalid-note-{i}")
                task = dict(rejection(reviews=2), runId=f"{i:032x}", reviewNote=note)
                message = self.record(run, task, save_feedback=True)
                self.assert_metadata(run, task, message)
                self.assertFalse((run / "feedback.json").exists())

    def test_feedback_cannot_bypass_terminal_rejection_or_identity_checks(self):
        task = dict(rejection("a", 2), reviewNote=FEEDBACK)
        for i, change in enumerate((dict(status="stopped"), dict(reviewState="approved"), dict(completed=4),
                                    dict(repairs=0), dict(prompt="different"), dict(runId="bad"),
                                    dict(workerCalls=[1, 1, 1, 2, 1]), dict(reviewDraft="private"))):
            with self.subTest(change=change):
                run = self.draft(f"invalid-task-{i}")
                self.assertIsNone(self.record(run, dict(task, **change), save_feedback=True))
                self.assertEqual(list(run.iterdir()), [])
        first = self.draft("recorded")
        self.assertIsNotNone(self.record(first, task))
        self.assertIsNone(self.record(first, task, save_feedback=True))
        self.assertFalse((first / "feedback.json").exists())
        duplicate = self.draft("duplicate")
        self.assertIsNone(self.record(duplicate, task, save_feedback=True))
        self.assertEqual(list(duplicate.iterdir()), [])

    def test_existing_feedback_files_and_links_are_never_replaced_or_followed(self):
        target = self.root / "elsewhere"
        target.write_bytes(b"original")
        missing = self.root / "missing"
        for i, kind in enumerate(("file", "symlink", "dangling", "hardlink", "directory")):
            with self.subTest(kind=kind):
                run = self.draft(kind)
                path = run / "feedback.json"
                if kind == "file":
                    path.write_bytes(b"original")
                elif kind == "hardlink":
                    os.link(target, path)
                elif kind == "directory":
                    path.mkdir()
                else:
                    path.symlink_to(missing if kind == "dangling" else target)
                before = path.lstat()
                task = dict(rejection("abcde"[i], 2), reviewNote=FEEDBACK)
                message = self.record(run, task, save_feedback=True)
                self.assert_metadata(run, task, message)
                self.assertEqual(path.lstat().st_ino, before.st_ino)
                self.assertEqual(target.read_bytes(), b"original")
                self.assertFalse(missing.exists())
                if kind == "file":
                    self.assertEqual(path.read_bytes(), b"original")

    def test_feedback_never_follows_a_linked_draft_or_parent(self):
        task = dict(rejection("a", 2), reviewNote=FEEDBACK)
        real = self.draft("real")
        alias = self.root / "draft-alias"
        alias.symlink_to(real, target_is_directory=True)
        parent = self.root / "alias"
        parent.symlink_to(self.root, target_is_directory=True)
        for path in (alias, parent / real.name):
            with self.subTest(path=path):
                self.assertIsNone(self.record(path, task, save_feedback=True))
                self.assertEqual(list(real.iterdir()), [])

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

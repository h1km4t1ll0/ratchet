"""Regrade file integrity, observed reads and literal answers independently."""

from collections import Counter
import json
from pathlib import Path

from cases import cases, exact_reply, workspace
from evidence import final_answer, supported
from record_checks import RecordChecks


class LineRecords(RecordChecks):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[2] / "docs" / "line-count-runs.json"
        cls.records = json.loads(path.read_text(encoding="utf-8"))

    def test_complete_comparison(self):
        pairs = [("roster", False), ("vacancies", True)]
        self.assertEqual(self.records["requests"], {case: cases[case] for case, _ in pairs})
        self.assertRegex(self.records["model_sha256"], r"^[a-f0-9]{64}$")
        for agent in ("baseline", "ouroboros", "ratchet"):
            run = self.records[agent]
            self.assertRegex(run["revision"], r"^[a-f0-9]{40}$")
            if agent != "ouroboros":
                self.assertRegex(run["binary_sha256"], r"^[a-f0-9]{64}$")
            self.assertEqual([(r["case"], r["changed"]) for r in run["attempts"]], pairs)
            for attempt in run["attempts"]:
                case, changed = attempt["case"], attempt["changed"]
                with self.subTest(agent=agent, case=case):
                    self.assertGreater(attempt["model_requests"], 0)
                    if attempt["status"] == "timeout":
                        self.assertEqual(agent, "ouroboros")
                        self.assertEqual(attempt["limit_seconds"], 1800)
                        self.assertNotIn("result", attempt)
                        self.assertNotIn("ok", attempt)
                        partial = attempt["partial"]
                        if partial is not None:
                            self.assertNotIn("ok", partial)
                            self.assertEqual((partial["case"], partial["changed"]), (case, changed))
                            self.assertNotIn("exact_reply_ok", partial)
                            if partial["snapshot"]:
                                snap = partial["snapshot"]
                                self.assertEqual(snap["changes"], {})
                                self.assertEqual(snap["inputs_sha256"], snap["files_sha256"])
                            self.assertIs(supported(case, partial["trace"]), partial["trace_ok"])
                        continue
                    self.assertEqual(attempt["status"], "finished")
                    self.assertNotIn("partial", attempt)
                    row = attempt["result"]
                    self.assertEqual((row["case"], row["changed"]), (case, changed))
                    self.assertIs(supported(case, row["trace"]), row["trace_ok"])
                    self.assertIs(exact_reply(case, row["text"], changed), row["exact_reply_ok"])
                    if row["snapshot"] is not None:
                        self.check_saved_files([{**row, **row["snapshot"]}])
                    else:
                        self.assertFalse(row["ok"])
                    if agent != "ouroboros":
                        self.assertIs(final_answer(row["completed"], row["text"]), row["answered"])
                    if agent == "ratchet":
                        self.assertTrue(row["ok"] and row["trace_ok"] and row["answered"] and row["exact_reply_ok"])
                        self.assertEqual(row["actions"], ["read"])
                        self.assertEqual(attempt["model_requests"], 1)
                    if row["trace"] is not None:
                        tools = [e["tool"] for e in row["trace"]]
                        self.assertEqual(dict(Counter(tools)) if agent == "ouroboros" else tools, row["actions"])
                        for step in row["trace"]:
                            self.assertIn(step["path"], set(workspace(case, changed)) | {None})

    def test_replay_file_tasks_after_read_changes(self):
        pack = self.records["regression"]
        self.assertEqual(pack["base"], "agent-split-runs.json")
        docs = Path(__file__).resolve().parents[2] / "docs"
        base = json.loads((docs / pack["base"]).read_text(encoding="utf-8"))
        self.assertEqual(base["model_sha256"], self.records["model_sha256"])
        prior = {(t["case"], t["changed"]): t for t in base["tasks"]}
        tasks = []
        for delta in pack["deltas"]:
            key = delta["case"], delta["changed"]
            with self.subTest(key=key):
                original = prior.pop(key)
                self.assertGreater(delta["seconds"], 0)
                self.assertLessEqual(delta.keys(), original.keys())
                current = {**original, **delta}
                self.assertEqual(current["inputs_sha256"], original["inputs_sha256"])
                self.assertEqual(current["files_sha256"], original["files_sha256"])
                self.assertTrue(current["ok"] and current["trace_ok"] and current["answered"])
                if current["case"] == "dispatch":
                    self.assertEqual(current["receipt"], {"path": "page.txt", "bytes": 7})
                    self.assertEqual(current["actions"], ["read", "read", "select_csv", "write", "read"])
                    self.assertTrue(all(call["success"] for call in current["trace"]))
                tasks.append(current)
        self.assertFalse(prior)
        calls = [event for row in tasks for event in row["trace"]]
        self.assertEqual(len(calls), 41)
        self.assertTrue(all(call["success"] is True for call in calls))
        run = {**base, "tasks": tasks, "revision": self.records["ratchet"]["revision"],
               "binary_sha256": self.records["ratchet"]["binary_sha256"]}
        self.check_new_run(run, list(base["requests"]))

    def test_controlled_drafts_and_private_counts(self):
        tools = self.records["tools"]
        controlled = tools["controlled_source"]
        self.assertEqual(len(controlled), 5)
        self.assertEqual(set(tools["requests"]), set(controlled) | {"local-a", "local-b"})
        self.assertEqual(len(set(tools["probes"])), 8)

        for stage in ("before", "after"):
            self.assertCountEqual([row["id"] for row in tools[stage]], tools["requests"].keys())
            for row in tools[stage]:
                key = row["id"]
                if key in controlled:
                    self.assertEqual(row["status"], "offered" if stage == "before" else "rejected")
                    if stage == "before":
                        self.assertRegex(row["digest"], r"^[a-f0-9]{64}$")
                    else:
                        self.assertIn("does not match", row["reason"])
                    continue
                if row["status"] == "rejected":
                    self.assertEqual((stage, key), ("before", "local-b"))
                    continue
                self.assertRegex(row["digest"], r"^[a-f0-9]{64}$")
                expected = []
                for text in tools["probes"]:
                    # Only LF ends a line. A CR inside a line is whitespace.
                    lines = text.split("\n")
                    if not lines[-1]:
                        lines.pop()
                    n = sum(bool(line.strip()) == (key == "local-a") for line in lines)
                    expected.append(str(n))
                correct = sum(x == y for x, y in zip(expected, row["outputs"], strict=True))
                self.assertEqual(row["correct"], correct)
                self.assertEqual(row["status"], "passed" if correct == len(expected) else "failed")
                if stage == "after":
                    self.assertEqual(row["measurement"], "nonblank" if key == "local-a" else "blank")
                    self.assertEqual(row["outputs"], expected)

        repeats = tools["repeat"]
        self.assertEqual([row["id"] for row in repeats], [f"local-count-{i}" for i in range(8)])
        self.assertEqual(sum(row["total"] for row in repeats), 48)
        for row in repeats:
            self.assertRegex(row["digest"], r"^[a-f0-9]{64}$")
            self.assertEqual(row["status"], "passed")
            self.assertEqual(row["correct"], row["total"])

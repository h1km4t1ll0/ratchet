"""Offline transcript fixtures. Never start a model, Docker or either agent."""

from decimal import Decimal
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "benchmarks"))
import campaign
import reporting
import protocol
import scoring
from cases import exact_reply, grade_files, workspace
from outcomes import expected


def evidence(pair=4, agent="ratchet", *, text="3537", changes=None, trace=None):
    trial = protocol.trial(pair, agent)
    task, changed = trial["case"], trial["changed"]
    inputs = workspace(task, changed)
    files = {**inputs, **(changes or {})}
    snapshot = {"inputs_sha256": protocol.digests(inputs), "files_sha256": protocol.digests(files),
                "changes": changes or {}}
    name = "read_file" if agent == "reference" else "read"
    if trace is None:
        trace = [{"tool": name, "path": "orders.csv", "success": True}]
    score = {"case": task, "changed": changed, "seconds": 2, "text": text, "snapshot": snapshot,
             "trace": trace, "ok": False, "trace_ok": False, "exact_reply_ok": False}
    if agent == "reference":
        score["reason"] = "final_message"
    else:
        score["completed"] = True
    log = [f"BEGIN {agent} {task}" + (" --changed" if changed else " "),
           'MODEL {"bytes":96,"tools":3}', 'MODEL {"bytes":98,"tools":3}',
           "SCORE " + json.dumps(score)]
    events = ["TRIAL " + json.dumps(trial), 'USAGE {"call":2,"reported_tokens":10}',
              'USAGE {"call":1,"reported_tokens":20}']
    return trial, log, events


def measure(values, exit_code=0):
    trial, log, events = values
    return scoring.measure(trial, "\n".join(log), "\n".join(events), exit_code)


class Grading(unittest.TestCase):
    def test_equal_budgets_and_pair_order(self):
        plan = protocol.plan()
        self.assertEqual(len(plan["tasks"]), 30)
        self.assertEqual(plan["budget"]["call_limit"], 6)
        self.assertEqual(plan["budget"]["limit_seconds"], 600)
        self.assertEqual(plan["budget"]["completion_tokens"], 512)
        for turn, row in enumerate(plan["tasks"], 1):
            for position, agent in enumerate(row["order"], 1):
                trial = protocol.trial(turn, agent)
                self.assertEqual((trial["pair"], trial["order"]), (turn, position))
                self.assertEqual(row["inputs_sha256"], protocol.digests(workspace(row["case"], row["changed"])))
                self.assertEqual(protocol.command(trial), [
                    "sh", "tests/live/run.sh", agent, "--matched", *(["--changed"] if row["changed"] else []),
                    row["case"]])
            if turn <= 15:
                self.assertEqual(row["order"], plan["tasks"][turn + 14]["order"][::-1])

    def test_recomputes_bytes_replies_and_traces_for_both_sides(self):
        for agent in ("ratchet", "reference"):
            result = measure(evidence(agent=agent))
            self.assertEqual(result["status"], "passed")
            self.assertTrue(result["trace_ok"])
            self.assertEqual((result["calls"], result["tokens"]), (2, 30))
            bad = evidence(agent=agent, text="100")
            bad[1][-1] = bad[1][-1].replace('"ok": false', '"ok": true')
            self.assertEqual(measure(bad)["status"], "wrong_result")
            self.assertEqual(measure(evidence(1, agent, text="wrong", trace=[]))["status"], "wrong_result")
            self.assertEqual(measure(evidence(19, agent, text="2803"))["status"], "passed")

    def test_independent_oracle_agrees_with_frozen_grader_on_all_inputs(self):
        for pair, row in enumerate(protocol.TASKS, 1):
            task, changed = row["case"], row["changed"]
            original = workspace(task, changed)
            answer, delta = expected(task, original)
            reply = answer or "Done"
            files = {path: value.encode("utf-8") for path, value in {**original, **delta}.items()}
            self.assertTrue(grade_files(task, reply, files, changed))
            self.assertIsNot(exact_reply(task, reply, changed), False)
            for agent in protocol.AGENTS:
                record = evidence(pair, agent, text=reply, changes=delta, trace=[])
                self.assertEqual(measure(record)["status"], "passed", (task, changed))
                if delta:
                    bad = {name: data + "!" for name, data in delta.items()}
                    record = evidence(pair, agent, text=reply, changes=bad, trace=[])
                else:
                    record = evidence(pair, agent, text=reply + "!", trace=[])
                self.assertEqual(measure(record)["status"], "wrong_result", (task, changed))

    def test_file_edits_require_real_changed_bytes_and_protected_inputs(self):
        for agent in ("ratchet", "reference"):
            incoming = evidence(7, agent, text="Saved", changes={"contact.txt": "priya@example.org"})
            row = measure(incoming)
            self.assertEqual(row["status"], "passed")
            self.assertFalse(row["trace_ok"])
            self.assertEqual(measure(evidence(7, agent, text="Saved"))["status"], "wrong_result")
            incoming[1][-1] = incoming[1][-1].replace("priya@example.org", "other@example.org")
            with self.assertRaises(ValueError):
                measure(incoming)
            for path in ("../escape", "service.log", "/absolute"):
                with self.assertRaises(ValueError):
                    measure(evidence(7, agent, changes={path: "extra"}))

    def test_no_provisional_score_survives_timeout_or_driver_error(self):
        record = evidence()
        self.assertEqual(measure(record, 137)["status"], "driver_error")
        record[1][-1] = 'TIMEOUT {"case":"invoice","limit_seconds":600,"changed":false}'
        self.assertEqual(measure(record)["status"], "timeout")
        record[1].append(evidence()[1][-1])
        with self.assertRaises(ValueError):
            measure(record)
        record = evidence(agent="reference")
        record[1][-1] = record[1][-1].replace("final_message", "round_limit")
        row = measure(record)
        self.assertTrue(row["objective_ok"])
        self.assertEqual(row["status"], "nonfinal")

    def test_rejects_mixed_transcripts_and_bad_numbers(self):
        for before, after in (('"changed": false', '"changed": 0'), ('"pair": 4', '"pair": 19'),
                              ('"order": 2', '"order": 1'), ('"bytes":96', '"bytes":true'),
                              ('"reported_tokens":10', '"reported_tokens":-1'),
                              ('"call":2', '"call":1'), ('"call":2', '"call":1,"call":2'),
                              ('"seconds": 2', '"seconds": NaN'), ("BEGIN ratchet", "BEGIN reference")):
            trial, log, events = evidence()
            with self.subTest(after=after), self.assertRaises(ValueError):
                measure((trial, [line.replace(before, after) for line in log],
                         [line.replace(before, after) for line in events]))
        record = evidence()
        record[1][1:1] = [record[1][1]] * 5
        self.assertEqual(measure(record)["status"], "over_budget")
        record = evidence()
        record[1][-1] = record[1][-1].replace('"seconds": 2', '"seconds": 601')
        self.assertEqual(measure(record)["status"], "over_budget")

    def test_missing_token_meter_is_unknown_and_zero_is_measured(self):
        record = evidence()
        record[2].pop()
        self.assertIsNone(measure(record)["tokens"])
        record[2].append('USAGE {"call":1,"reported_tokens":null}')
        self.assertIsNone(measure(record)["tokens"])
        record[2][-1] = 'USAGE {"call":1,"reported_tokens":0}'
        self.assertEqual(measure(record)["tokens"], 10)

    def test_retry_must_match_a_settled_failure_on_the_same_path(self):
        event = {"tool": "read", "path": "orders.csv", "success": False}
        trace = [event, {**event, "success": True}]
        self.assertEqual(measure(evidence(trace=trace))["recovered_tools"], 1)
        trace[-1]["path"] = "policy.txt"
        self.assertEqual(measure(evidence(trace=trace))["recovered_tools"], 0)


class Campaigns(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name)
        self.root = self.work / "first"
        self.revision, self.binary = "a" * 40, "b" * 64
        campaign.create(self.root, "import", "test-cpu", 4, self.revision, self.binary)

    def cli(self, *args, status=0):
        proc = subprocess.run([sys.executable, "-I", "-B", str(ROOT / "benchmarks/bench.py"), *args],
                              capture_output=True, text=True, cwd=self.work, timeout=10)
        self.assertEqual(proc.returncode, status, proc.stderr)
        return proc.stdout

    def files(self, record):
        stdout, stderr = self.work / "log", self.work / "events"
        stdout.write_text("\n".join(record[1]) + "\n", encoding="utf-8")
        stderr.write_text("\n".join(record[2]) + "\n", encoding="utf-8")
        return stdout, stderr

    def ingest(self, root, record, exit_code=0):
        return campaign.import_logs(root, record[0], *self.files(record), exit_code)

    def test_cli_import_both_sides_is_repeatable_and_keeps_all_pairs(self):
        self.assertEqual(json.loads(self.cli("plan")), protocol.plan())
        for agent in protocol.AGENTS:
            stdout, stderr = self.files(evidence(agent=agent))
            internal_name = agent if agent == "ratchet" else protocol.PIN["package"]
            args = ["import", self.root, "--agent", internal_name, "--pair", "4", "--stdout", stdout,
                    "--stderr", stderr, "--exit", "0"]
            self.assertEqual(json.loads(self.cli(*args))["status"], "passed")
            self.cli(*args, status=2)
        first = self.cli("report", self.root, "--usd-per-million", "3.5")
        self.assertEqual(first, self.cli("report", self.root, "--usd-per-million", "3.5"))
        data = json.loads(first)
        self.assertEqual((data["paired"]["both"], data["paired"]["ungraded"]), (1, 29))
        self.assertFalse(data["order_observed"])
        self.assertEqual(len(data["turns"]), 60)
        for side in data["agents"].values():
            self.assertEqual((side["scheduled"], side["metered_turns"]), (30, 1))
            self.assertIsNone(side["campaign_tokens"])
            self.assertIsNone(side["estimated_usd"])
        self.assertNotIn('"text"', first)
        self.assertIn("1 / 30", self.cli("report", self.root, "--markdown"))
        self.cli("report", self.root, "--usd-per-million", "nan", status=2)
        self.cli("run", self.root, status=2)

    def test_changed_evidence_is_never_reused_or_counted(self):
        record = evidence()
        self.ingest(self.root, record)
        folder = campaign.slot(self.root, record[0])
        (folder / "stdout.log").write_text("SCORE {}")
        data = reporting.report(self.root)
        self.assertEqual(data["agents"]["ratchet"]["status_counts"]["invalid"], 1)
        self.assertEqual(data["paired"]["ungraded"], 30)
        manifest = self.root / "campaign.json"
        value = json.loads(manifest.read_text())
        value["budget"]["limit_seconds"] += 1
        manifest.write_text(json.dumps(value))
        with self.assertRaises(ValueError):
            reporting.report(self.root)

    def test_diff_distinguishes_fixes_regressions_and_missing_evidence(self):
        after = self.work / "after"
        campaign.create(after, "import", "test-cpu", 4, "c" * 40, "d" * 64)
        self.ingest(self.root, evidence(text="incorrect"))
        self.ingest(after, evidence())
        self.ingest(self.root, evidence(19, text="2803"))
        self.ingest(after, evidence(19, text="incorrect"))
        self.ingest(after, evidence(agent="reference"))
        result = json.loads(self.cli("diff", self.root, after))["pairs_by_agent"]
        self.assertEqual(result["ratchet"]["fixed"], [4])
        self.assertEqual(result["ratchet"]["regressed"], [19])
        self.assertEqual(len(result["reference"]["ungraded"]), 30)
        other = self.work / "other"
        campaign.create(other, "import", "test-cpu", 1, self.revision, self.binary)
        self.cli("diff", self.root, other, status=2)

    def test_serial_runner_stops_on_a_failed_driver_and_never_reruns_a_slot(self):
        root = self.work / "record"
        seen = []

        def script(args, **options):
            index = len(seen)
            trial = list(protocol.schedule())[index]
            self.assertEqual(args, protocol.command(trial))
            seen.append(args)
            _, log, events = evidence(trial["pair"], trial["agent"], text="0", trace=[])
            options["stdout"].write(("\n".join(log) + "\n").encode())
            options["stderr"].write(("\n".join(events) + "\n").encode())
            return subprocess.CompletedProcess(args, 17 if index == 1 else 0)

        with patch.object(campaign, "binary_identity", return_value=(self.revision, self.binary)):
            campaign.create(root, "live", "test-cpu", 4)
        with patch.object(campaign, "preflight"), patch.object(campaign.subprocess, "run", side_effect=script):
            with self.assertRaisesRegex(ValueError, "exited"):
                campaign.run(root, 2)
            self.assertEqual(len(seen), 2)
            self.assertEqual(campaign.run(root, 2)["recorded"], 2)
            self.assertEqual(campaign.run(root, 2)["recorded"], 0)
            self.assertEqual(len(seen), 4)
        rows = reporting.report(root)["turns"]
        self.assertEqual(rows[1]["status"], "driver_error")
        self.assertEqual(rows[4]["status"], "missing")

    def test_cost_requires_complete_usage_and_a_declared_rate(self):
        rows = [measure(evidence()) for _ in range(30)]
        self.assertIsNone(reporting.summarize(rows, None)["estimated_usd"])
        summary = reporting.summarize(rows, Decimal("2.50"))
        self.assertEqual(summary["campaign_tokens"], 900)
        self.assertEqual(Decimal(summary["estimated_usd"]), Decimal("0.00225"))
        rows[-1]["tokens"] = None
        self.assertIsNone(reporting.summarize(rows, Decimal("2.50"))["estimated_usd"])

    def test_import_never_follows_a_symlink_and_rejects_nonmatching_logs(self):
        stdout, stderr = self.files(evidence())
        link = self.work / "link"
        link.symlink_to(stdout)
        with self.assertRaises(OSError):
            campaign.import_logs(self.root, protocol.trial(4, "ratchet"), link, stderr, 0)
        with self.assertRaises(ValueError):
            campaign.import_logs(self.root, protocol.trial(4, "reference"), stdout, stderr, 0)
        self.assertEqual(list(self.root.iterdir()), [self.root / "campaign.json"])


if __name__ == "__main__":
    unittest.main()

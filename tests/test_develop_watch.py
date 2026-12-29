"""Observe a disposable mission without granting the viewer a control channel."""
import http.client
import json
from pathlib import Path
import tempfile
import threading
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/develop"))
import develop
from progress import Progress
from session import HexSession, MissionStopped, _MissionExit
import watch


RUN = "1a" * 16
PROMPT = "Private mission prompt and source excerpts"
FINDINGS = ["Plan and findings.", "Source location.", "Boundary case."]
PROPOSAL = '{"title":"Private fourth phase","edits":[]}'


def task(completed, **fields):
    status = "completed" if completed == 4 else "running"
    review = "approved" if completed == 4 else "requested"
    return dict(dict(id="mission", runId=RUN, phases=4, completed=completed, status=status,
                     reviewState=review, reviewNote="Reviewed.", parallelism=2, callLimit=16,
                     prompt=PROMPT, updated=100 + completed), **fields)


def transcript():
    rows = []
    for phase, text in enumerate(FINDINGS + [PROPOSAL], 1):
        rows.extend([
            dict(role="user", taskRun=RUN, phase=phase, phases=4, time=10,
                 content=PROMPT if phase == 1 else f"Phase {phase} of 4"),
            dict(role="action", time=11, content="private tool call"),
            dict(role="observation", time=12, content="private tool output"),
            dict(role="assistant", taskReport=RUN, base=phase - 1, attempt=str(phase) * 32,
                 time=13, content=text),
        ])
    return rows


class Watch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.run = self.folder / "draft-example"
        self.run.mkdir()

    def progress(self, chat=True):
        return Progress(self.run, "Inspect code", ["src/main.rt"], "a" * 40, "full", watch_chat=chat)

    def sample(self, view, status, rows=None):
        session = Mock()
        session._api.side_effect = [status, rows]
        view._sample(session, PROMPT, threading.Event())
        ops = [entry.args[0] for entry in session._api.call_args_list]
        if "messages" in ops:
            self.assertEqual(session._api.call_args.kwargs["id"], "mission")
        return ops

    def test_watch_chat_implies_watch_and_requires_a_mission(self):
        argv = ["develop", "--watch-chat", "--file", "src/main.rt", "Inspect"]
        with patch.object(sys, "argv", argv), patch.object(sys, "stderr"), patch.object(develop, "ROOT", self.folder):
            with self.assertRaises(SystemExit) as failure:
                develop.main()
            self.assertEqual(failure.exception.code, 2)
            self.assertFalse((self.folder / "build").exists())
        with patch.object(develop, "Checkout") as checkout, patch.object(develop, "_prepare") as prepare:
            with self.assertRaisesRegex(ValueError, "--mission"):
                develop.propose(self.folder, self.run, [], "Inspect", "full", watch_chat=True)
            checkout.assert_not_called()
            checkout.return_value.base = "a" * 40
            checkout.return_value.files = ["src/main.rt"]
            checkout.return_value.sources.return_value = {"src/main.rt": "fn main() {}"}
            develop.propose(self.folder, self.run, ["src/main.rt"], "Inspect", "full",
                            mission=True, watch_chat=True)
            self.assertTrue(prepare.call_args.args[-1].watch_chat)
            self.assertEqual(watch.latest(self.folder)["chat"], [])

    def test_ordinary_watch_never_reads_or_publishes_chat(self):
        view = self.progress(False)
        self.assertEqual(self.sample(view, task(3)), ["taskStatus"])
        view.approved({"task": task(4)})
        snapshot = watch.latest(self.folder)
        self.assertNotIn("chat", snapshot)
        self.assertEqual(snapshot["stage"], "applying")

    def test_phase_usage_detaches_validated_counters_before_the_next_heartbeat(self):
        view = self.progress(False)
        usage = [dict(callsUsed=n, meteredCalls=n, reportedTokens=10 * n) for n in (1, 0, 1, 0)]
        status = task(1, staged=3, workerCalls=[1, 0, 1, 0, 0], phaseUsage=usage,
                      callsUsed=2, meteredCalls=2, reportedTokens=20)
        self.assertEqual(self.sample(view, status), ["taskStatus"])
        public = watch.latest(self.folder)["task"]
        self.assertEqual(public["workerCalls"], status["workerCalls"])
        self.assertEqual(public["phaseUsage"], usage)
        usage[0]["reportedTokens"] = "private"
        usage.append("private")
        view.update()
        self.assertEqual(watch.latest(self.folder)["task"], public)

    def test_phase_usage_requires_exact_counts_and_worker_identity(self):
        view = self.progress()
        usage = [dict(callsUsed=n, meteredCalls=n, reportedTokens=n * 3) for n in (1, 2, 1, 3)]
        status = task(4, workerCalls=[1, 2, 1, 2, 1], phaseUsage=usage, repairs=1,
                      callsUsed=7, meteredCalls=7, reportedTokens=21)
        view.approved(dict(task=status, reports=[*FINDINGS, PROPOSAL]))
        self.assertEqual(watch.latest(self.folder)["task"]["phaseUsage"], usage)
        for change in (dict(workerCalls=None), dict(workerCalls=[2, 1, 1, 2, 1]),
                       dict(reportedTokens=22), dict(phaseUsage=None),
                       dict(phaseUsage=[dict(usage[0], note="private"), *usage[1:]]),
                       dict(phaseUsage=[dict(usage[0], callsUsed=True), *usage[1:]])):
            with self.subTest(change=change):
                self.sample(view, dict(status, **change))
                latest = watch.latest(self.folder)
                self.assertNotIn("phaseUsage", latest["task"])
                self.assertNotIn("workerCalls", latest["task"])
                self.assertNotIn("private", json.dumps(latest))

    def test_worker_rows_are_detached_and_do_not_leak_unvalidated_fields(self):
        view = self.progress(False)
        rows = [dict(callsUsed=n, meteredCalls=n, reportedTokens=10 * n) for n in (1, 0, 1, 0, 0)]
        status = task(1, staged=3, workerCalls=[1, 0, 1, 0, 0], workerUsage=rows,
                      phaseUsage=[r.copy() for r in rows[:4]], callsUsed=2, meteredCalls=2, reportedTokens=20)
        self.sample(view, status)
        public = watch.latest(self.folder)["task"]
        self.assertEqual(public["workerUsage"], rows)
        rows[0]["note"] = "private"
        view.update()
        self.assertEqual(watch.latest(self.folder)["task"], public)
        self.sample(view, status)
        self.assertNotIn("workerUsage", watch.latest(self.folder)["task"])
        self.assertNotIn("private", json.dumps(watch.latest(self.folder)))

    def test_duplicate_phase_fields_cannot_overwrite_a_live_snapshot(self):
        view = self.progress(False)
        view.update("mission", task=task(1))
        session = HexSession(self.folder, self.run, 4)
        raw = b'{"id":"mission","completed":2,"phaseUsage":[{"callsUsed":0,"callsUsed":1}]}'
        session._compose = Mock(return_value=raw)
        view._sample(session, PROMPT, threading.Event())
        self.assertEqual(watch.latest(self.folder)["task"]["completed"], 1)

    def test_live_reports_follow_saved_prefix_then_approved_receipt(self):
        view = self.progress()
        for completed, read in [(0, False), (1, True), (1, False), (3, True), (3, False)]:
            ops = self.sample(view, task(completed, reviewDraft="Private draft"), transcript())
            self.assertEqual(ops, ["taskStatus", "messages"] if read else ["taskStatus"])
            snapshot = watch.latest(self.folder)
            self.assertEqual(snapshot["chat"], FINDINGS[:completed])
            for private in (PROMPT, "private tool", "Private draft", RUN, PROPOSAL, "attempt"):
                self.assertNotIn(private, json.dumps(snapshot))
        confirmed = ["Confirmed first report.", *FINDINGS[1:]]
        view.approved({"task": task(4), "reports": confirmed + [PROPOSAL]})
        view.update("ready")
        snapshot = watch.latest(self.folder)
        self.assertEqual(snapshot["chat"], confirmed)
        self.assertNotIn("Private fourth phase", json.dumps(snapshot))

    def test_missing_stale_or_other_missions_cannot_replace_the_live_prefix(self):
        view = self.progress()
        self.sample(view, task(1), transcript())
        for status in (None, {}, task(2, id="other"), task(2, phases=3), task(2, prompt="other"),
                       task(2, callLimit=4), task(2, parallelism=1), task(2, status="completed"),
                       task(2, runId=""), task(2, runId="b" * 32), task(2, updated=1),
                       task(0), task(True), task(-1), task(5), task(2.0)):
            self.assertEqual(self.sample(view, status), ["taskStatus"])
        changed = transcript()
        changed[3]["content"] = "Unconfirmed replacement"
        self.sample(view, task(2), changed)
        self.assertEqual(watch.latest(self.folder)["chat"], FINDINGS[:1])

    def test_receipt_fills_a_fast_mission_without_reading_phase_four(self):
        view = self.progress()
        self.assertEqual(self.sample(view, task(4)), ["taskStatus"])
        self.assertEqual(watch.latest(self.folder)["chat"], [])
        view.approved({"task": task(4), "reports": FINDINGS + [PROPOSAL]})
        self.assertEqual(watch.latest(self.folder)["chat"], FINDINGS)

    def test_untrusted_or_incomplete_rows_cannot_supply_a_report(self):
        changes = [
            (0, dict(taskRun="b" * 32)), (0, dict(phase=True)), (0, dict(phase=2)),
            (0, dict(phases=3)), (0, dict(content="another prompt")), (0, dict(job=None)),
            (1, dict(role="assistant")), (2, dict(role="user")), (3, dict(role="observation")),
            (3, dict(base=False)), (3, dict(base=1)), (3, dict(attempt="")),
            (3, dict(attempt="not a valid attempt")), (3, dict(taskReport="b" * 32)),
            (3, dict(job="nightly")), (3, dict(decision=False)), (3, dict(reviewDraft="private")),
            (3, dict(content=PROMPT)), (3, dict(content=["list"])), (3, dict(content="  ")),
            (3, dict(content="\ud800")), (3, dict(content="雪" * 5462)),
        ]
        for index, fields in changes:
            with self.subTest(index=index, fields=list(fields)):
                rows = transcript()
                rows[index].update(fields)
                self.sample(self.progress(), task(1), rows)
                self.assertEqual(watch.latest(self.folder)["chat"], [])
        for rows in (None, {}, transcript()[:3], [None], transcript() * 17):
            self.sample(self.progress(), task(1), rows)
            self.assertEqual(watch.latest(self.folder)["chat"], [])
        rows = transcript()
        rows[7]["attempt"] = rows[3]["attempt"]
        self.sample(self.progress(), task(2), rows)
        self.assertEqual(watch.latest(self.folder)["chat"], [])

    def test_read_failure_waits_for_new_evidence_and_never_retries_a_provider(self):
        view = self.progress()
        for error in (RuntimeError("private failure"), OSError("private failure"), RecursionError()):
            self.assertEqual(self.sample(view, error), ["taskStatus"])
        self.assertEqual(self.sample(view, task(1), RuntimeError("private failure")), ["taskStatus", "messages"])
        self.assertEqual(self.sample(view, task(1), transcript()), ["taskStatus"])
        self.assertEqual(watch.latest(self.folder)["chat"], [])
        self.assertEqual(self.sample(view, task(2), transcript()), ["taskStatus", "messages"])
        result = watch.latest(self.folder)
        self.assertEqual(result["chat"], FINDINGS[:2])
        self.assertNotIn("private failure", json.dumps(result))

    def stop_mission(self, view, status, rows=None, failure=MissionStopped):
        # Exercise the actual mission exit and teardown order without starting Compose.
        session = HexSession(self.folder, self.run, 4)
        session._ready = True
        session._bridge = Mock()
        session._bridge.poll.return_value = None
        session._compose = Mock(side_effect=_MissionExit("Mission exited."))
        events = []

        def read(op, **fields):
            events.append(op)
            if op == "taskStatus":
                return status
            if op == "stats":
                return dict(usage=dict(count=status["callsUsed"], failed=0))
            if isinstance(rows, Exception):
                raise rows
            return rows

        session._api = Mock(side_effect=read)
        session.close = lambda: events.append("close")
        with view, self.assertRaises(failure) as error:
            develop._review(session, PROMPT, Mock(base="a" * 40, files=["src/main.rt"]), self.run, view)
        self.assertIsNone(session.on_mission_stop)
        session._compose.assert_called_once()
        self.assertEqual(events.pop(), "close")
        if "messages" in events:
            fields = session._api.call_args.kwargs
            self.assertEqual(fields["id"], "mission")
            self.assertTrue(0 < fields["timeout"] <= 4)
        snapshot = watch.latest(self.folder)
        self.assertEqual(snapshot["stage"], "stopped")
        for secret in (RUN, PROMPT, "private", PROPOSAL, "attempt"):
            self.assertNotIn(secret, json.dumps(snapshot) + str(error.exception))
        return events, snapshot

    def test_interruption_reads_the_confirmed_prefix_once_before_teardown(self):
        view = self.progress()
        self.sample(view, task(1), transcript())
        stopped = task(2, status="interrupted", callsUsed=3, workerCalls=[1, 1, 1, 0, 0],
                       error="private error", reviewNote="private note")
        events, snapshot = self.stop_mission(view, stopped, transcript())
        self.assertEqual(events, ["taskStatus", "messages"])
        self.assertEqual(snapshot["chat"], FINDINGS[:2])
        self.assertIn("interrupted", snapshot["stopReason"])

    def test_confirmed_rejection_fills_a_missed_read_without_the_private_review(self):
        view = self.progress()
        self.sample(view, task(3), OSError())
        rejected = task(3, status="failed", reviewState="rejected", repairs=1,
                        callsUsed=7, workerCalls=[1, 1, 1, 2, 2], reviewNote="private feedback")
        events, snapshot = self.stop_mission(view, rejected, transcript(), RuntimeError)
        self.assertEqual(events, ["taskStatus", "stats", "messages"])
        self.assertEqual(snapshot["chat"], FINDINGS)
        self.assertIn("failure.json", snapshot["reviewNote"])

    def test_terminal_read_requires_opt_in_confirmation_and_missing_reports(self):
        stopped = task(2, status="stopped", callsUsed=3, workerCalls=[1, 1, 1, 0, 0])
        view = self.progress(False)
        events, snapshot = self.stop_mission(view, stopped)
        self.assertEqual(events, ["taskStatus"])
        self.assertNotIn("chat", snapshot)
        for change in (dict(completed=1), dict(runId="b" * 32), dict(updated=0),
                       dict(status="running"), dict(prompt="other")):
            with self.subTest(change=change):
                view = self.progress()
                self.sample(view, task(1), transcript())
                failure = _MissionExit if "prompt" in change or "status" in change else MissionStopped
                events, snapshot = self.stop_mission(view, dict(stopped, **change), failure=failure)
                self.assertEqual(events, ["taskStatus"])
                self.assertEqual(snapshot["chat"], [] if "runId" in change else FINDINGS[:1])

    def test_terminal_read_cannot_replace_the_prefix_or_mask_a_stop(self):
        changed = transcript()
        changed[3]["attempt"] = "b" * 32
        stopped = task(2, status="failed", callsUsed=3, workerCalls=[1, 1, 1, 0, 0])
        for rows in (changed, OSError("private failure"), TypeError("private bug")):
            with self.subTest(rows=type(rows)):
                view = self.progress()
                self.sample(view, task(1), transcript())
                events, snapshot = self.stop_mission(view, stopped, rows)
                self.assertEqual(events, ["taskStatus", "messages"])
                self.assertEqual(snapshot["chat"], FINDINGS[:1])

    def test_terminal_read_skips_an_exhausted_poll_budget(self):
        stopped = task(1, status="interrupted", callsUsed=1, workerCalls=[1, 0, 0, 0, 0])
        with patch("progress.time.monotonic", side_effect=[100, 104]):
            events, snapshot = self.stop_mission(self.progress(), stopped, transcript())
        self.assertEqual(events, ["taskStatus"])
        self.assertEqual(snapshot["chat"], [])

    def test_byte_limit_never_slices_a_report_or_shifts_a_later_phase_into_its_place(self):
        view = self.progress()
        exact = "雪" * 5461 + "!"
        rows = transcript()
        rows[3]["content"] = exact
        self.sample(view, task(1), rows)
        self.assertEqual(watch.latest(self.folder)["chat"], [exact])
        view.approved({"task": task(4), "reports": [exact, exact + "!", "Third.", PROPOSAL]})
        self.assertEqual(watch.latest(self.folder)["chat"], [exact])

    def test_isolated_view_uses_allowlist_and_does_not_read_raw_receipts(self):
        with Progress(self.run, "Inspect code", ["src/main.rt"], "a" * 40, "interface") as view:
            view.update("mission", task=dict(id="mission", runId="a", prompt="sensitive", reviewKey="secret",
                                            completed=1, outline=["A", "B", "C", "D"], callsUsed=1))
            (self.run / "response.json").write_text("private")
            data = watch.latest(self.folder)
            self.assertEqual(data["task"]["completed"], 1)
            self.assertEqual(data["stage"], "mission")
            for word in ("secret", "sensitive", "private"):
                self.assertNotIn(word, json.dumps(data))
            view.update("ready", revision="c" * 40)
        self.assertEqual(watch.latest(self.folder)["stage"], "ready")
        self.assertEqual(watch.latest(self.folder, "draft-different"), None)

    def test_failure_leaves_an_explicit_stop_without_error_contents(self):
        with self.assertRaises(RuntimeError):
            with Progress(self.run, "Check", [], "a" * 40, "full"):
                raise RuntimeError("private path")
        result = watch.latest(self.folder)
        self.assertEqual(result["stage"], "stopped")
        self.assertNotIn("private path", json.dumps(result))

    def test_latest_uses_start_time_and_pinned_run_cannot_switch(self):
        other = self.folder / "draft-new"
        other.mkdir()
        with Progress(self.run, "First", [], "a" * 40, "full") as first:
            with Progress(other, "Second", [], "b" * 40, "full") as second:
                second.update(started=first.data["started"] + 1)
                first.update("verifying")
                self.assertEqual(watch.latest(self.folder)["goal"], "Second")
                self.assertEqual(watch.latest(self.folder, self.run.name)["goal"], "First")

    def test_no_follow_and_no_mixed_or_partial_snapshots(self):
        private = self.folder / "private"
        private.write_text('{"started":99,"branch":"hex/draft-example","secret":true}')
        (self.run / "progress.json").symlink_to(private)
        self.assertIsNone(watch.latest(self.folder))
        other = self.folder / "forbidden"
        other.mkdir()
        (other / "progress.json").write_text(private.read_text())
        (self.folder / "draft-other").symlink_to(other)
        self.assertIsNone(watch.latest(self.folder))

    def test_read_only_server_requires_local_host_and_bearer(self):
        server = watch.viewer(self.folder, 0)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        address, port = server.server_address
        self.assertEqual(address, "127.0.0.1")
        def get(path, key="", method="GET", **headers):
            client = http.client.HTTPConnection(address, port, timeout=3)
            try:
                client.request(method, path, headers={"Authorization": "Bearer " + key, **headers})
                res = client.getresponse()
                return res.status, res.read(), res.headers
            finally:
                client.close()
        key = server.key
        status, page, headers = get("/")
        self.assertEqual(status, 200)
        self.assertNotIn(key.encode(), page)
        self.assertIn(b'src="/share.js"', page)
        status, script, script_headers = get("/share.js")
        self.assertEqual(status, 200)
        self.assertNotIn(key.encode(), script)
        self.assertEqual(script_headers["Content-Type"], "text/javascript")
        self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertEqual(get("/progress")[0], 403)
        self.assertEqual(get("/progress", key, Host="example.org")[0], 403)
        self.assertEqual(get("/progress", key, Origin="https://example.org")[0], 403)
        self.assertEqual(get("/progress", key, "POST")[0], 501)
        self.assertEqual(get("/../session.py", key)[0], 404)
        status, data, headers = get("/progress", key)
        self.assertEqual((status, json.loads(data)), (200, None))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers["Access-Control-Allow-Origin"])


if __name__ == "__main__":
    unittest.main()

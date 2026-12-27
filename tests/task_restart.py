"""Restart the isolated HTTP engine against its actual saved task checkpoints."""

import json
import subprocess
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from queue import Queue
from threading import Event

import codex_bridge
from background_tasks import ADMIN, CHAT, GOAL, OPERATOR, OTHER, SETTINGS, VIEWER, EngineFixture, Peer


FIRST = "Inventory shows seven open issues."
FINAL = "Confirmed all seven open issues."
TOKEN = "fixture-secret-never-store-in-task"


class RestartPeer(Peer):
    def tenants(self):
        if self.server.scan_gate:
            entered, release = self.server.scan_gate
            entered.set()
            if not release.wait(12):
                self.server.unexpected.append("scheduler scan timed out")
        return super().tenants()

    def read_record(self, rows, data):
        if data["ns"] == "test:other" and data["k"] == "task":
            # The scheduler visits default first. No test polls the other
            # namespace until the scheduler has reached it on its own.
            self.server.scanned.set()
        return super().read_record(rows, data)

    def task_write(self, rows, data):
        db = self.server
        if db.competing_write:
            # An unrelated writer won between the scan and the claim.
            with db.task_lock:
                rows["task"] = db.competing_write
            db.competing_write = None
        result = super().task_write(rows, data)
        if result == "saved" and data["v"]:
            saved = json.loads(data["v"])
            if saved["status"] == "stopping":
                db.stopping = data["v"]
            if saved["status"] == "running" and saved["active"] == 0 and saved["completed"] == 0:
                db.initial = rows.copy()
            if (db.pause_checkpoint and saved["status"] == "running" and saved["active"] == 0
                    and db.pause_checkpoint[0].items() <= saved.items()):
                _, entered, release = db.pause_checkpoint
                db.pause_checkpoint = None
                entered.set()
                if not release.wait(12):
                    db.unexpected.append("checkpoint acknowledgement timed out")
        return result

    def task_publish(self, rows, data):
        result = super().task_publish(rows, data)
        if result == "saved":
            self.server.published.set()
        return result


class RestartFixture(EngineFixture):
    def setUp(self):
        super().setUp()
        self.db.settings = dict(SETTINGS, token=TOKEN)
        self.db.scanned, self.db.published = Event(), Event()
        self.db.pause_checkpoint = self.db.scan_gate = self.db.competing_write = None
        self.db.RequestHandlerClass = RestartPeer
        self.rows = self.db.records["test"]

    def kill(self):
        self.process.kill()
        self.process.wait(timeout=5)

    def restart(self, gated=False):
        self.db.scanned.clear()
        if gated:
            self.db.scan_gate = Event(), Event()
            self.addCleanup(self.db.scan_gate[1].set)
        self.launch("me")  # Check readiness without touching task status or state.
        if gated:
            self.assertTrue(self.db.scan_gate[0].wait(8), "missing startup scan")
        else:
            self.assertTrue(self.db.scanned.wait(8), "startup scan did not reach other tenant")

    def assert_public(self, task):
        self.assertEqual(task["autoResume"], 1)
        for field in ("resumeConfig", "resumeOwner", "revision", "attempt", "active", "evidence"):
            self.assertNotIn(field, task)
        self.assertNotIn(TOKEN, str(task))

    def crash_after_save(self, ticket, request, match):
        # Kill after the write is durable, before the worker receives its acknowledgement.
        entered, release = Event(), Event()
        self.db.pause_checkpoint = match, entered, release
        try:
            task = self.api("taskStart", ticket, **request)
            self.assertTrue(entered.wait(10), f"missing checkpoint {match}")
            self.kill()
            return task
        finally:
            release.set()

    def checkpoint(self, ticket=ADMIN, opt_in=True, codex=False, **fields):
        if not codex:
            self.answer(FIRST)
        request = dict(CHAT, callLimit=2)
        request.update(fields)
        if opt_in:
            request["autoResume"] = 1
        task = self.crash_after_save(ticket, request, dict(completed=1))
        rows = self.db.records["test" if ticket == ADMIN else "test:other"]
        saved = json.loads(rows["task"])
        self.assertEqual(saved["runId"], task["runId"])
        self.assertEqual((saved["status"], saved["active"], saved["attempt"]), ("running", 0, ""))
        self.assertEqual((saved["completed"], saved["callsUsed"]), (1, 1))
        self.assertNotIn(TOKEN, rows["task"])
        self.assertNotIn(self.env["RATCHET_URL"], rows["task"])
        if opt_in:
            self.assert_public(task)
            self.assertEqual(saved["autoResume"], 1)
            self.assertIsInstance(saved["resumeConfig"], str)
            self.assertTrue(saved["resumeConfig"])
        else:
            for record in (task, saved):
                self.assertNotIn("autoResume", record)
        return saved

    def assert_idle_restart(self, status="interrupted"):
        before, calls = self.rows.copy(), len(self.db.requests)
        self.restart()
        self.assertEqual(self.rows, before)
        if status:
            task = self.wait_for(status)
            self.assertEqual(self.api("state")["task"], task)
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), calls)

    def manual_finish(self, saved, used=2):
        self.answer(FINAL)
        self.api("taskResume", runId=saved["runId"], completed=1)
        self.assertEqual(self.wait_for("completed")["callsUsed"], used)
        self.assertEqual(self.replies(), [FIRST, FINAL])
        self.assertEqual(len(self.db.requests), used)

    @contextmanager
    def bridge(self, *answers, dual=False):
        # Reuse the scripted host without changing the saved provider on pairing.
        host = codex_bridge.CodexBridge()
        host.dual = dual
        host.ready, host.closing = Event(), Event()
        host.requests, host.script = [], Queue()
        for answer in answers:
            host.script.put((answer if callable(answer) else dict(ok=True, answer=answer, tokens=17), False))
        with subprocess.Popen(["/engine", "codex-bridge"], cwd=self.root, env=self.env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8") as host.bridge:
            with ThreadPoolExecutor(max_workers=1) as pool:
                running = pool.submit(host.host)
                try:
                    self.assertTrue(host.ready.wait(8), "missing bridge handshake")
                    self.assertFalse(running.done())
                    yield host.requests
                finally:
                    host.disconnect()
                    running.result(timeout=5)

    def waiting_for_codex(self):
        deadline = time.monotonic() + 6
        while True:
            task = self.api("taskStatus")
            self.assertEqual(task["status"], "running")
            if task.get("waitingForCodex") == 1:
                break
            self.assertLess(time.monotonic(), deadline, "missing Codex wait state")
            time.sleep(0.05)
        self.assert_public(task)
        return task

    def wait_for_pairing(self):
        self.db.settings = dict(self.db.settings, codex="on")
        with self.bridge(FIRST) as requests:
            self.checkpoint(codex=True)
            self.assertEqual(len(requests), 1)
        self.restart()
        task = self.waiting_for_codex()
        self.assertEqual((task["callsUsed"], task["meteredCalls"], task["reportedTokens"]), (1, 1, 17))
        self.assertEqual(self.replies(), [FIRST])
        self.assertIsNone(self.api("taskStatus", OTHER))
        self.assertEqual(self.db.requests, [])
        return task


class TaskRestart(RestartFixture):
    def test_only_admin_can_explicitly_request_automatic_restart(self):
        for invalid in (0, 2, -1, "1", True, None):
            with self.subTest(value=invalid):
                self.api("taskStart", **CHAT, autoResume=invalid, reject=True)
        for ticket in (OPERATOR, VIEWER, ""):
            self.api("taskStart", ticket, **CHAT, autoResume=1, reject=True)
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.db.requests, [])

    def test_clean_checkpoint_runs_before_a_status_read_and_only_once(self):
        saved = self.checkpoint()
        entered, release = self.answer(FINAL, hold=True)
        self.restart()
        self.assertTrue(entered.wait(8), "no automatic second phase")
        task = self.api("taskStatus")
        self.assert_public(task)
        self.assertEqual((task["status"], task["completed"], task["runId"]), ("running", 1, saved["runId"]))
        self.assertEqual((task["callLimit"], task["callsUsed"]), (2, 2))
        self.assertNotEqual(json.loads(self.rows["task"])["resumeOwner"], saved["resumeOwner"])
        self.api("taskResume", runId=task["runId"], completed=1, reject=True)
        self.assertIn(FIRST, str(self.db.requests[1]["messages"]))
        self.assertNotIn("tools", self.db.requests[1])
        release.set()
        done = self.wait_for("completed")
        self.assert_public(done)
        self.assertEqual((done["completed"], done["callsUsed"]), (2, 2))
        self.kill()
        self.assert_idle_restart("completed")
        self.assertEqual(self.replies(), [FIRST, FINAL])
        self.assertEqual(len(self.db.requests), 2)
        rows = self.api("messages", id="notes")
        self.assertEqual([r["phase"] for r in rows if r.get("taskRun") == saved["runId"]], [1, 2])

    def test_status_reads_cannot_claim_or_spend_the_checkpoint(self):
        saved = self.checkpoint()
        before = self.rows.copy()
        entered, _ = self.answer(FINAL)
        self.restart(gated=True)
        pending = self.api("taskStatus")
        self.assert_public(pending)
        self.assertEqual((pending["status"], pending["completed"], pending["callsUsed"]), ("running", 1, 1))
        self.assertEqual(self.api("state")["task"], pending)
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), 1)
        self.db.scan_gate[1].set()
        self.assertTrue(entered.wait(8))
        self.assertEqual(self.wait_for("completed")["runId"], saved["runId"])
        self.assertEqual(self.replies(), [FIRST, FINAL])

    def test_stop_before_startup_scan_prevents_the_claim(self):
        saved = self.checkpoint()
        self.restart(gated=True)
        run = saved["runId"]
        self.api("taskStop", OPERATOR, runId=run, reject=True)
        self.api("taskStop", OTHER, runId=run, reject=True)
        self.api("taskStop", runId="different", reject=True)
        self.assertEqual(self.api("taskStatus")["status"], "running")
        stopped = self.api("taskStop", runId=run)
        self.assertEqual((stopped["status"], stopped["completed"], stopped["callsUsed"]), ("stopped", 1, 1))
        self.db.scanned.clear()  # Ignore the other tenant's rejected Stop above.
        self.db.scan_gate[1].set()
        self.assertTrue(self.db.scanned.wait(8))
        self.assertEqual(self.api("taskStatus"), stopped)
        self.assertEqual(self.replies(), [FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_nondefault_tenant_uses_only_its_own_chat_and_budget(self):
        self.answer("Default tenant secret.")
        self.answer("Private conclusion.")
        self.api("taskStart", **CHAT)
        self.wait_for("completed")
        before = self.rows.copy()
        saved = self.checkpoint(OTHER, prompt="Independent inventory.")
        started, _ = self.answer(FINAL)
        self.restart()
        self.assertTrue(started.wait(8))
        done = self.wait_for("completed", OTHER)
        self.assertEqual((done["runId"], done["callsUsed"]), (saved["runId"], 2))
        self.assertEqual(self.replies(OTHER), [FIRST, FINAL])
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), 4)
        messages = str(self.db.requests[-1]["messages"])
        for content in ("Independent inventory.", FIRST):
            self.assertIn(content, messages)
        for content in (GOAL, "Default tenant secret.", "Private conclusion."):
            self.assertNotIn(content, messages)

    def test_default_is_manual_even_at_a_clean_checkpoint(self):
        saved = self.checkpoint(opt_in=False)
        self.assert_idle_restart()
        self.assertNotIn("autoResume", self.api("taskStatus"))
        self.manual_finish(saved)

    def test_initial_save_before_any_report_is_not_a_completed_checkpoint(self):
        self.checkpoint()
        self.rows.clear()
        self.rows.update(self.db.initial)
        self.assert_idle_restart()
        self.assertEqual(self.api("taskStatus")["completed"], 0)
        self.assertEqual(self.replies(), [])

    def test_changed_connection_or_tools_require_manual_resume(self):
        saved = self.checkpoint()
        for change in (dict(provider="offline"), dict(toolProtocol="json"), dict(tools="read"),
                       dict(revision="a" * 32)):
            with self.subTest(change=change):
                self.db.settings = dict(SETTINGS, token=TOKEN, **change)
                try:
                    self.assert_idle_restart()
                finally:
                    self.kill()
        self.db.settings = dict(SETTINGS, token=TOKEN, model="another-fixture")
        self.assert_idle_restart()
        self.manual_finish(saved)
        self.assertEqual(self.db.requests[-1]["model"], "another-fixture")
        self.assertNotIn("autoResume", self.api("taskStatus"))

    def test_changed_endpoint_with_identical_public_config_cannot_resume(self):
        before = self.api("state")["config"]
        self.checkpoint()
        self.env["RATCHET_URL"] += "?route=changed"
        self.assert_idle_restart()
        self.assertEqual(self.api("state")["config"], before)

    def test_missing_budget_insufficient_attempts_or_uncertain_checkpoint_cannot_dispatch(self):
        saved = self.checkpoint(phases=3, callLimit=3)
        unbudgeted = saved.copy()
        for key in ("callLimit", "callsUsed", "meteredCalls", "reportedTokens", "phaseUsage"):
            del unbudgeted[key]
        spent = [dict(saved["phaseUsage"][0], callsUsed=2), *saved["phaseUsage"][1:]]
        for change in (None, dict(callsUsed=2, phaseUsage=spent), dict(active=1), dict(attempt="a" * 32),
                       dict(status="stopping"), dict(resumeConfig="bad")):
            with self.subTest(change=change):
                self.rows["task"] = json.dumps(dict(saved, **change) if change else unbudgeted)
                try:
                    self.assert_idle_restart(status=None)
                finally:
                    self.kill()
        self.rows["task"] = json.dumps(saved)
        started, _ = self.answer("Checked the inventory.")
        self.answer(FINAL)
        self.restart()
        self.assertTrue(started.wait(8))
        self.assertEqual(self.wait_for("completed")["callsUsed"], 3)
        self.assertEqual(len(self.db.requests), 3)

    def test_competing_stop_wins_before_the_startup_claim(self):
        saved = self.checkpoint()
        stopped = json.dumps(dict(saved, status="stopped", revision="f" * 32))
        self.db.competing_write = stopped
        self.restart()
        self.assertIsNone(self.db.competing_write)
        self.assertEqual(self.api("taskStatus")["status"], "stopped")
        self.assertEqual(self.rows["task"], stopped)
        self.assertEqual(self.replies(), [FIRST])
        self.assertEqual(len(self.db.requests), 1)

    def test_inflight_attempt_spends_its_slot_and_needs_manual_resume(self):
        self.answer(FIRST)
        started, release = self.answer("Lost reply.", hold=True)
        task = self.api("taskStart", **CHAT, callLimit=3, autoResume=1)
        try:
            self.assertTrue(started.wait(8))
            self.kill()
        finally:
            release.set()
        saved = json.loads(self.rows["task"])
        self.assertEqual((saved["active"], saved["callsUsed"]), (1, 2))
        self.assertTrue(saved["attempt"])
        self.assert_idle_restart()
        self.assertEqual(self.replies(), [FIRST])
        self.manual_finish(task, used=3)

    def test_legacy_unacknowledged_append_recovers_only_on_inspection(self):
        self.answer(FIRST)
        entered, release = Event(), Event()
        self.db.pause_report = FIRST, entered, release
        task = self.api("taskStart", **CHAT, callLimit=2, autoResume=1)
        try:
            self.assertTrue(entered.wait(8))
            self.kill()
        finally:
            release.set()
        # Older workers saved the identifier only on the reply.
        header, reply = [json.loads(line) for line in self.rows["sessions/notes"].splitlines()]
        header.pop("taskAttempt", None)
        self.rows["sessions/notes"] = json.dumps(header) + "\n" + json.dumps(reply) + "\n"
        before = self.rows.copy()
        self.restart()
        self.assertEqual(self.rows, before)
        self.assertEqual(len(self.db.requests), 1)
        paused = self.wait_for("interrupted")
        self.assertEqual(paused["completed"], 1)
        self.assertEqual(self.replies(), [FIRST])
        self.manual_finish(task)

    def test_stopping_and_stopped_are_never_restarted(self):
        self.answer(FIRST)
        entered, release = self.answer("Cancelled.", hold=True)
        task = self.api("taskStart", **CHAT, autoResume=1)
        try:
            self.assertTrue(entered.wait(8))
            self.api("taskStop", runId=task["runId"])
            self.assertEqual(self.wait_for("stopped")["completed"], 1)
            self.kill()
        finally:
            release.set()
        self.assert_idle_restart("stopped")
        self.kill()
        self.rows["task"] = self.db.stopping
        self.assert_idle_restart()

    def test_failure_does_not_restart_the_provider(self):
        self.answer(FIRST)
        self.answer(None)
        self.api("taskStart", **CHAT, autoResume=1)
        self.wait_for("failed")
        self.kill()
        self.assert_idle_restart("failed")
        self.assertEqual(self.replies(), [FIRST])
        self.assertEqual(len(self.db.requests), 2)

    def test_late_codex_pairing_uses_the_last_reserved_slot_once(self):
        task = self.wait_for_pairing()
        with self.bridge(FINAL) as requests:
            done = self.wait_for("completed")
            self.assertEqual(done["runId"], task["runId"])
            self.assertFalse(done.get("waitingForCodex"))
            self.assertEqual((done["callsUsed"], done["meteredCalls"], done["reportedTokens"]), (2, 2, 34))
            self.assertEqual(len(requests), 1)
            self.assertIn(FIRST, str(requests[0]["messages"]))
        self.assertEqual(self.replies(), [FIRST, FINAL])
        self.assertEqual(self.db.requests, [])

    def test_stop_while_waiting_for_codex_spends_no_attempt(self):
        task = self.wait_for_pairing()
        self.api("taskStop", runId=task["runId"])
        stopped = self.wait_for("stopped")
        self.assertFalse(stopped.get("waitingForCodex"))
        self.assertEqual(stopped["callsUsed"], 1)
        self.assertEqual(self.replies(), [FIRST])
        self.assertEqual(self.db.requests, [])

    def test_paid_sibling_publishes_before_the_disconnected_final_phase(self):
        def middle(frame):
            prompt = frame["messages"][-1]["content"]
            phase = 2 if "phase 2 of 4" in prompt else 3
            self.assertIn(f"phase {phase} of 4", prompt)
            return dict(ok=True, answer=f"Checked phase {phase}.", tokens=17)

        self.db.settings = dict(self.db.settings, codex="on")
        with self.bridge(codex_bridge.PLAN, middle, middle, dual=True) as requests:
            request = dict(codex_bridge.MISSION, autoResume=1)
            self.crash_after_save(ADMIN, request, dict(completed=2, staged=3))
            self.assertEqual(len(requests), 3)
        self.assertNotIn("Checked phase 3.", self.rows["sessions/notes"])
        self.restart()
        self.assertTrue(self.db.published.wait(8), "saved sibling blocked by missing bridge")
        task = self.waiting_for_codex()
        self.assertEqual((task["completed"], task["callsUsed"], task["reportedTokens"]), (3, 3, 51))
        self.assertNotIn("staged", task)
        reports = [codex_bridge.PLAN, "Checked phase 2.", "Checked phase 3."]
        self.assertEqual(self.replies(), reports)
        with self.bridge(FINAL) as requests:
            done = self.wait_for("completed")
            self.assertEqual((done["callsUsed"], done["reportedTokens"]), (4, 68))
            self.assertEqual(len(requests), 1)
            self.assertIn("Checked phase 3.", str(requests[0]["messages"]))
        self.assertEqual(self.replies(), reports + [FINAL])
        self.assertEqual(self.db.requests, [])

    def test_approved_draft_publishes_once_without_pairing_or_a_spare_call(self):
        self.db.settings = dict(self.db.settings, codex="on")
        with self.bridge(FIRST, FINAL, "PASS\nMatches the inventory.") as requests:
            request = dict(CHAT, callLimit=3, autoResume=1, review=1)
            task = self.crash_after_save(ADMIN, request, dict(reviewState="approved"))
            self.assertEqual(len(requests), 3)
        saved = json.loads(self.rows["task"])
        self.assertEqual((saved["reviewDraft"], saved["callsUsed"]), (FINAL, 3))
        self.assertNotIn(FINAL, self.rows["sessions/notes"])
        self.restart()
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["reviewState"], done["callsUsed"]), (task["runId"], "approved", 3))
        self.assertNotIn("reviewDraft", json.loads(self.rows["task"]))
        self.assertEqual(self.replies(), [FIRST, FINAL])
        self.kill()
        self.assert_idle_restart("completed")
        self.assertEqual(self.replies(), [FIRST, FINAL])
        self.assertEqual(self.db.requests, [])


if __name__ == "__main__":
    unittest.main()

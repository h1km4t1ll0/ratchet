"""Drive the compiled HTTP server with a disposable database and model.

The provider can hold an answer while the test disconnects, reads progress,
stops the worker or kills the server. No local model or credentials are used.
"""

import json
import os
import subprocess
import tempfile
import time
import unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Empty, Queue
from threading import Event, Thread


ADMIN, OTHER, OPERATOR, VIEWER = (letter * 64 for letter in "abcd")
ACCOUNTS = {
    ADMIN: ("default", "admin"), OTHER: ("other", "admin"),
    OPERATOR: ("default", "operator"), VIEWER: ("default", "viewer"),
}
GOAL = "Compare the notes and report outstanding work."
CHAT = dict(id="notes", prompt=GOAL, phases=2)
SETTINGS = dict(provider="local", model="fixture", toolProtocol="native", token="",
                tools="list,read,write,edit,move,mkdir,plugin,remember,propose", steps="2")


def tool(name, **args):
    call = dict(type="function", id="call1", function=dict(name=name, arguments=json.dumps(args)))
    return dict(message=dict(tool_calls=[call]), finish_reason="tool_calls")


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, obj, code=200, pause=None):
        body = json.dumps(obj).encode()
        try:
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if pause is not None:
                started, release = pause
                split = len(body) // 2
                self.wfile.write(body[:split])
                self.wfile.flush()
                started.set()
                if not release.wait(12):
                    return
                body = body[split:]
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # A stopped worker or killed engine may have disconnected.

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/model":
            self.server.requests.append(data)
            try:
                reply, started, release, partial, finished = self.server.answers.get_nowait()
            except Empty:
                return self.respond({}, 503)
            try:
                if not partial:
                    started.set()
                    if not release.wait(12) or reply is None:
                        return self.respond({}, 503)
                choice = dict(message=dict(content=reply)) if isinstance(reply, str) else reply
                pause = (started, release) if partial else None
                return self.respond(dict(choices=[choice]), pause=pause)
            finally:
                if finished is not None:
                    finished.set()

        op, key, value = data["op"], data["k"], data["v"]
        rows = self.server.records.setdefault(data["ns"], {})
        result = ""
        if op == "auth":
            identity = ACCOUNTS.get(key)
            result = json.dumps(dict(tenant=identity[0], role=identity[1]) if identity else {})
        elif op == "get":
            result = rows.get(key, "")
        elif op == "put":
            rows[key] = value
        elif op == "append":
            rows[key] = rows.get(key, "") + value
            if data["ns"] == "test" and key == "sessions/notes" and self.server.pause_report:
                expected, saved, release = self.server.pause_report
                row = json.loads(value)
                if row["role"] == "assistant" and row["content"] == expected:
                    self.server.pause_report = None
                    saved.set()
                    if not release.wait(12):
                        return self.respond({}, 503)
        elif op == "delete":
            rows.pop(key, None)
        elif op == "delete-chat":
            for prefix in ("titles/", "sessions/"):
                rows.pop(prefix + key, None)
        elif op == "list":
            result = "\n".join(k[len(key):] for k in rows.copy() if k.startswith(key))
        elif op == "load-settings":
            result = json.dumps(getattr(self.server, "settings", SETTINGS))
        elif op == "memory-state":
            result = json.dumps(dict(text="", revision="new"))
        elif op == "session-list":
            result = "[]"
        elif op == "run-guards":
            result = "{}"
        elif op == "health":
            result = "fixture"
        elif op == "tenants":
            result = "default\nother"
        else:
            self.server.unexpected.append(op)
            return self.respond({}, 400)
        self.respond(dict(value=result))


class EngineFixture(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.db = ThreadingHTTPServer(("127.0.0.1", 0), Peer)
        self.db.records = {"test": {}}
        self.db.pause_report = None
        self.db.answers = Queue()
        self.db.requests = []
        self.db.unexpected = []
        self.addCleanup(self.db.server_close)
        self.addCleanup(self.db.shutdown)
        Thread(target=self.db.serve_forever, kwargs=dict(poll_interval=0.05), daemon=True).start()
        endpoint = f"http://127.0.0.1:{self.db.server_port}"
        self.env = dict(os.environ, RATCHET_NAMESPACE="test", RATCHET_DB_URL=endpoint + "/rpc",
                        RATCHET_URL=endpoint + "/model", RATCHET_PROJECT="/admin-only-root")
        self.launch()

    def tearDown(self):
        self.assertEqual(self.db.unexpected, [])

    def launch(self, probe="taskStatus"):
        with (self.root / "engine.log").open("ab") as log:
            process = subprocess.Popen(["/engine", "serve"], env=self.env, cwd=self.root,
                                       stdout=log, stderr=subprocess.STDOUT)
        self.process = process
        self.addCleanup(process.wait, timeout=5)
        self.addCleanup(process.kill)
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            self.assertIsNone(process.poll(), "engine exited before serving requests")
            try:
                self.api(probe)
                return
            except ConnectionRefusedError:
                time.sleep(0.05)
        self.fail("engine did not start")

    def api(self, op, ticket=ADMIN, reject=False, timeout=4, **fields):
        conn = HTTPConnection("127.0.0.1", 7000, timeout=timeout)
        try:
            headers = {"X-Ratchet": "1", "Cookie": "ratchet_session=" + ticket}
            conn.request("POST", "/api", json.dumps(dict(op=op, **fields)), headers)
            response = conn.getresponse()
            payload = json.loads(response.read())
        finally:
            conn.close()
        if reject:
            self.assertIn(response.status, (400, 401), (op, payload))
            return payload["error"]
        self.assertEqual(response.status, 200, (op, payload))
        return payload["data"]

    def answer(self, reply, hold=False, *, partial=False, finished=None):
        started, release = Event(), Event()
        self.db.answers.put((reply, started, release, partial, finished))
        self.addCleanup(release.set)
        if not hold:
            release.set()
        return started, release

    def wait_for(self, target, ticket=ADMIN, timeout=8):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            task = self.api("taskStatus", ticket)
            if task["status"] == target:
                return task
            time.sleep(0.05)
        self.fail(f"Expected {target}, got {task}")

    def replies(self, ticket=ADMIN):
        rows = self.api("messages", ticket, id="notes")
        return [r["content"] for r in rows if r["role"] == "assistant"]

    def assert_released(self, before):
        # The saved status can arrive just before the worker drops its lock.
        while self.api("state")["busy"]:
            self.assertLess(time.monotonic() - before, 3)
            time.sleep(0.05)
        self.assertLess(time.monotonic() - before, 3)


class BackgroundTasks(EngineFixture):
    def stop_stalled_provider(self, partial):
        self.answer("Saved findings.")
        finished = Event()
        started, release = self.answer("Obsolete answer.", hold=True, partial=partial, finished=finished)
        run = self.api("taskStart", **CHAT)["runId"]
        self.assertTrue(started.wait(8))
        self.assertEqual(self.api("taskStatus")["completed"], 1)
        before = time.monotonic()
        self.api("taskStop", runId=run)
        stopped = self.wait_for("stopped", timeout=3)
        self.assert_released(before)
        self.assertEqual((stopped["runId"], stopped["completed"]), (run, 1))
        # A real mutation needs the workspace lock. The old provider has
        # still sent neither a complete reply nor a connection close.
        self.api("rename", id="notes", input="Review in progress")
        self.assertEqual(self.db.records["test"]["titles/notes"], "Review in progress")
        self.assertEqual(self.replies(), ["Saved findings."])
        self.assertEqual(len(self.db.requests), 2)
        self.assertFalse(finished.is_set())

        # Release the stale response while the new attempt owns the phase.
        resumed, finish_resume = self.answer("New answer.", hold=True)
        self.api("taskResume", runId=run, completed=1)
        self.assertTrue(resumed.wait(3))
        self.assertFalse(finished.is_set())
        release.set()
        self.assertTrue(finished.wait(3))
        self.assertEqual(self.api("taskStatus")["completed"], 1)
        finish_resume.set()
        self.assertEqual(self.wait_for("completed")["completed"], 2)
        self.assertEqual(self.replies(), ["Saved findings.", "New answer."])
        self.assertNotIn("Obsolete answer.", str(self.api("messages", id="notes")))
        self.assertEqual(len(self.db.requests), 3)

    def test_stop_before_response_headers(self):
        self.stop_stalled_provider(partial=False)

    def test_stop_during_partial_response_body(self):
        self.stop_stalled_provider(partial=True)

    def test_stop_after_report_saved_before_append_returns(self):
        reports = ["First report saved.", "Final report saved."]
        for completed, target in enumerate(("stopped", "completed")):
            saved, release = Event(), Event()
            self.addCleanup(release.set)
            self.db.pause_report = reports[completed], saved, release
            self.answer(reports[completed])
            if completed == 0:
                run = self.api("taskStart", **CHAT)["runId"]
            else:
                stale = self.api("taskResume", reject=True, runId=run, completed=0)
                self.assertIn("Task progress changed", stale)
                self.api("taskResume", runId=run, completed=1)
            self.assertTrue(saved.wait(8))
            # The report is visible in chat while progress still shows the previous phase.
            self.assertEqual(self.replies(), reports[:completed + 1])
            stop = self.api("taskStop", runId=run, completed=completed)
            self.assertEqual((stop["status"], stop["completed"]), ("stopping", completed))
            release.set()
            task = self.wait_for(target)
            self.assert_released(time.monotonic())
            self.assertEqual((task["runId"], task["completed"]), (run, completed + 1))
            self.assertEqual(self.replies(), reports[:completed + 1])
            self.assertEqual(len(self.db.requests), completed + 1)
        rows = self.api("messages", id="notes")
        self.assertEqual([row["phase"] for row in rows if row.get("taskRun") == run], [1, 2])

    def test_delayed_response_is_not_retried(self):
        first = self.answer("Slow headers.", hold=True)
        second = self.answer("Slow body.", hold=True, partial=True)
        self.api("taskStart", **CHAT)
        for completed, (started, release) in enumerate((first, second)):
            self.assertTrue(started.wait(8))
            time.sleep(1.25)
            current = self.api("taskStatus")
            self.assertEqual((current["status"], current["completed"]), ("running", completed))
            self.assertEqual(len(self.db.requests), completed + 1)
            release.set()
        self.wait_for("completed")
        self.assertEqual(self.replies(), ["Slow headers.", "Slow body."])
        self.assertEqual(len(self.db.requests), 2)

    def test_async_stop_and_continue_from_reviewed_progress(self):
        db = self.db.records["test"]
        db["titles/notes"] = "Original title"
        db["sessions/notes"] = "".join(json.dumps(dict(role=role, content=text)) + "\n"
                                      for role, text in [("user", "Earlier request"), ("assistant", "Existing reply")])
        (self.root / "workspace" / "notes.txt").write_text("Item 12 is open.")
        self.answer(tool("read", path="notes.txt"))
        self.answer("Found item 12.")
        started, release = self.answer("Discard this late reply.", hold=True)
        # The HTTP connection is already closed before the first phase ends.
        task = self.api("taskStart", **CHAT)
        run = task["runId"]
        self.assertEqual((task["id"], task["status"], task["completed"]), ("notes", "running", 0))
        self.assertTrue(started.wait(8))
        live = self.api("taskStatus")
        self.assertEqual((live["runId"], live["completed"]), (run, 1))
        self.assertEqual(self.api("state")["task"], live)
        self.assertEqual(db["titles/notes"], "Original title")
        self.assertEqual(self.replies(), ["Existing reply", "Found item 12."])
        first, follow_up, second = self.db.requests
        self.assertIn("Existing reply", str(first["messages"]))
        self.assertIn("Item 12 is open.", str(follow_up["messages"]))
        self.assertNotIn("tools", follow_up)  # The second and final step must give an answer.
        self.assertIn("Found item 12.", str(second["messages"]))
        self.assertIn("read", [t["function"]["name"] for t in first["tools"]])
        self.assertNotIn("/admin-only-root", str(first))
        self.api("taskStart", reject=True, **CHAT)
        self.api("taskResume", reject=True, runId=run, completed=1)
        self.api("taskStop", reject=True, runId="old")
        self.api("deleteChat", reject=True, id="notes")
        self.assertEqual(self.api("taskStop", runId=run)["status"], "stopping")
        release.set()
        self.assertEqual(self.wait_for("stopped")["completed"], 1)
        self.api("taskResume", reject=True, runId=run, completed=0)
        self.api("taskResume", reject=True, runId="old", completed=1)
        self.assertEqual(len(self.db.requests), 3)
        self.answer("Item 12 needs a decision.")
        self.api("taskResume", runId=run, completed=1)
        done = self.wait_for("completed")
        self.assertEqual((done["runId"], done["completed"]), (run, 2))
        self.assertEqual(len(self.db.requests), 4)
        self.assertIn("Found item 12.", str(self.db.requests[-1]["messages"]))
        self.assertEqual(self.replies(), ["Existing reply", "Found item 12.", "Item 12 needs a decision."])
        rows = self.api("messages", id="notes")
        # A stopped attempt and its explicit retry refer to the same phase.
        self.assertEqual([row["phase"] for row in rows if row.get("taskRun") == run], [1, 2, 2])
        self.assertNotIn("Discard this late reply.", str(rows))
        self.api("taskResume", reject=True, runId=run, completed=2)
        self.api("deleteChat", id="notes")
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.replies(), [])

    def test_restart_requires_explicit_resume(self):
        self.answer("Phase one survived.")
        started, release = self.answer("Lost connection.", hold=True)
        run = self.api("taskStart", **CHAT)["runId"]
        self.assertTrue(started.wait(8))
        self.process.kill()
        self.process.wait(timeout=5)
        release.set()
        self.launch()
        interrupted = self.wait_for("interrupted")
        self.assertEqual((interrupted["runId"], interrupted["completed"]), (run, 1))
        self.assertEqual(self.api("state")["task"], interrupted)
        self.assertEqual(self.replies(), ["Phase one survived."])
        self.api("taskResume", reject=True, runId=run, completed=0)
        self.assertEqual(len(self.db.requests), 2)
        self.answer("Phase two recovered.")
        self.api("taskResume", runId=run, completed=1)
        self.wait_for("completed")
        self.assertEqual(len(self.db.requests), 3)
        self.assertIn("Phase one survived.", str(self.db.requests[-1]["messages"]))
        self.assertEqual(self.replies(), ["Phase one survived.", "Phase two recovered."])

    def test_restart_restores_long_report_excerpt(self):
        # The full turn exceeds the chat window. The two multibyte characters
        # straddle the 1,024-character limit of the saved excerpt.
        report = "Check item 419. ".ljust(1023, "x") + "界雪" + "y" * 34000
        self.answer(report)
        started, release = self.answer("Interrupted reply.", hold=True)
        run = self.api("taskStart", **CHAT)["runId"]
        self.assertTrue(started.wait(8))
        self.process.kill()
        self.process.wait(timeout=5)
        release.set()
        self.launch()
        interrupted = self.wait_for("interrupted")
        self.assertEqual((interrupted["runId"], interrupted["completed"]), (run, 1))
        self.assertEqual(len(self.db.requests), 2)

        self.answer("Checked item 419.")
        self.api("taskResume", runId=run, completed=1)
        self.assertEqual(self.wait_for("completed")["completed"], 2)
        self.assertEqual(len(self.db.requests), 3)
        messages = self.db.requests[-1]["messages"]
        self.assertEqual(messages[-1]["content"].rsplit("\n", 1)[-1], report[:1024])
        self.assertNotIn("雪", str(messages))
        self.assertEqual(self.replies(), [report, "Checked item 419."])
        rows = self.api("messages", id="notes")
        self.assertEqual(str(rows).count("Check item 419."), 1)
        self.assertNotIn("Interrupted reply.", str(rows))

    def test_long_report_continues_without_logging_model_instructions(self):
        # Beyond the normal 32 KiB chat window, the next phase needs the
        # checkpoint. The full answer should still appear exactly once.
        report = "Check item 418. " + "x" * 34000 + "Original report ends here."
        self.answer(report)
        self.answer("Confirmed item 418.")
        self.answer("Item 418 needs a review.")
        run = self.api("taskStart", **dict(CHAT, phases=3))["runId"]
        done = self.wait_for("completed")
        self.assertEqual(done["completed"], 3)
        self.assertNotIn("checkpoint", done)
        first, second, third = self.db.requests
        self.assertIn("Inspect the available evidence", first["messages"][-1]["content"])
        self.assertIn("Check item 418.", second["messages"][-1]["content"])
        self.assertNotIn("Original report ends here.", str(second["messages"]))
        self.assertIn("Confirmed item 418.", str(third["messages"]))
        rows = self.api("messages", id="notes")
        headers = [r for r in rows if r["role"] == "user"]
        self.assertEqual([h["content"] for h in headers], [GOAL, "Phase 2 of 3", "Phase 3 of 3"])
        self.assertEqual([(h["taskRun"], h["phase"], h["phases"]) for h in headers],
                         [(run, 1, 3), (run, 2, 3), (run, 3, 3)])
        self.assertEqual(self.replies(), [report, "Confirmed item 418.", "Item 418 needs a review."])
        self.assertNotIn("Previous findings", str(rows))
        self.assertEqual(str(rows).count("Check item 418."), 1)

        # The next interactive turn still records the actual chat message.
        self.answer("The item is ready for review.")
        self.api("chat", id="notes", input="Summarize in one sentence.")
        follow_up = self.api("messages", id="notes")[-2]
        self.assertEqual(follow_up["content"], "Summarize in one sentence.")
        self.assertNotIn("taskRun", follow_up)
        self.assertIn("Item 418 needs a review.", str(self.db.requests[-1]["messages"]))

    def test_tenant_isolation_and_admin_controls(self):
        for ticket in (VIEWER, OPERATOR, ""):
            self.api("taskStart", ticket, reject=True, **CHAT)
        started, release = self.answer("Primary tenant.", hold=True)
        first = self.api("taskStart", **CHAT)
        self.assertTrue(started.wait(8))
        run = first["runId"]
        for ticket in (VIEWER, OPERATOR):
            self.api("taskStop", ticket, reject=True, runId=run)
            self.api("taskResume", ticket, reject=True, runId=run, completed=0)
        self.api("stop", OPERATOR, reject=True)
        self.api("stop", ADMIN, reject=True)
        self.assertIsNone(self.api("taskStatus", OTHER))
        self.assertEqual(self.api("messages", OTHER, id="notes"), [])
        self.answer("Other tenant.")
        self.answer("Other tenant finished.")
        other = self.api("taskStart", OTHER, **dict(CHAT, prompt="Independent review."))
        self.assertNotEqual(run, other["runId"])
        self.api("taskStop", OTHER, reject=True, runId=run)
        self.wait_for("completed", OTHER)
        self.assertEqual(self.replies(OTHER), ["Other tenant.", "Other tenant finished."])
        self.assertNotIn(GOAL, str(self.db.requests[1:]))
        self.answer("Primary tenant finished.")
        release.set()
        self.wait_for("completed")
        self.assertEqual(self.replies(), ["Primary tenant.", "Primary tenant finished."])

    def test_invalid_budget_write_attempt_and_failed_provider(self):
        for bad in (dict(phases=1), dict(phases=13), dict(phases="2"),
                    dict(prompt="  "), dict(prompt="é" * 4097)):
            self.api("taskStart", reject=True, **dict(CHAT, **bad))
        self.assertIsNone(self.api("taskStatus"))
        self.assertEqual(self.db.requests, [])
        self.answer(tool("write", path="notes.txt", input="unapproved"))
        self.api("taskStart", access="full", **CHAT)
        blocked = self.wait_for("failed")
        self.assertEqual(blocked["completed"], 0)
        self.assertFalse((self.root / "workspace" / "notes.txt").exists())
        offered = {entry["function"]["name"] for entry in self.db.requests[0]["tools"]}
        self.assertTrue({"read", "list"} <= offered)
        self.assertTrue(offered.isdisjoint({"write", "edit", "mkdir", "move", "remember", "computer",
                                            "schedule", "plugin", "propose", "create_tool", "run_tool"}))
        self.answer("Good progress.")
        self.answer(None)
        self.api("taskResume", runId=blocked["runId"], completed=0)
        failed = self.wait_for("failed")
        self.assertEqual(failed["completed"], 1)
        self.assertIn("503", failed["error"])
        self.assertEqual(self.replies(), ["Good progress."])
        self.assertEqual(len(self.db.requests), 3)

    def test_replacing_a_checkpoint_requires_review_and_a_persistent_server(self):
        for op in ("taskStart", "taskResume"):
            result = subprocess.run(["/engine", "api", json.dumps(dict(op=op, **CHAT))],
                                    cwd=self.root, env=self.env, capture_output=True, timeout=4)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b"HTTP server", result.stderr)
        self.assertIsNone(self.api("taskStatus"))
        self.answer("Keep these findings.")
        self.answer(None)
        run = self.api("taskStart", **CHAT)["runId"]
        self.wait_for("failed")
        for stale in ({}, dict(runId="other", completed=1), dict(runId=run, completed=0)):
            self.api("taskStart", reject=True, **CHAT, **stale)
        self.assertEqual(self.api("taskStatus")["runId"], run)
        self.answer("Next report.")
        self.answer("Done.")
        replacement = self.api("taskStart", runId=run, completed=1, **CHAT)
        self.assertNotEqual(replacement["runId"], run)
        self.wait_for("completed")
        self.assertEqual(self.replies(), ["Keep these findings.", "Next report.", "Done."])


if __name__ == "__main__":
    unittest.main()

"""Replay a private conversation across engine restarts with a scripted Codex peer."""

from datetime import datetime, timedelta, timezone
import json
import os
import subprocess
from threading import Thread
import time

from mission_soak import Fixture, Soak, main, require


class Mail(Fixture):
    def do_GET(self):
        self.respond({})

    def do_POST(self):
        if self.path != "/unread":
            self.send_error(404)
            return
        credentials = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.headers_seen.append((credentials, self.headers.get("Cookie"), self.headers.get("Authorization")))
        self.respond(dict(messages=[
            dict(id="1"*64, title="Invoice due tomorrow", sender="Synthetic supplier", date="Today"),
            dict(id="2"*64, title="Sale ends soon", sender="Newsletter", date="Today"),
            dict(id="3"*64, title="Meeting verification code 123456", sender="Sign-in", date="Today")
        ]))

    def respond(self, obj):
        body = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Agenda(Soak):
    def run(self):
        self.peer.headers_seen = []
        self.requests = []
        os.environ["RATCHET_MAIL"] = f"http://127.0.0.1:{self.peer.server_port}"
        self.launch(first=True)
        with subprocess.Popen(["/engine", "codex-bridge"], text=True, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE) as proc:
            host = Thread(target=self.script, args=(proc,), daemon=True)
            host.start()
            try:
                self.exercise()
            finally:
                proc.kill()
                host.join(timeout=3)

    def plan(self):
        tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
        return dict(tasks=[
            dict(kind="prepare", title="Plan a light kit", detail="Long walks with a camera.",
                 due=0, refs=[0, 1]),
            dict(kind="remind", title="Check the reservation", detail="Bring the camera.",
                 due=tomorrow.strftime("%Y-%m-%d %H:%M"), refs=[1])
        ])

    def script(self, proc):
        for line in proc.stdout:
            frame = json.loads(line)
            reply = dict(ok=True)
            if "messages" in frame:
                messages = frame["messages"]
                system = messages[0]["content"]
                answer = "Understood."
                if "private planner" in system:
                    self.requests.append(json.loads(messages[1]["content"]))
                    answer = json.dumps(self.plan())
                elif "actual deliverable" in system:
                    self.requests.append(json.loads(messages[1]["content"]))
                    answer = "Pack one light lens, a spare battery and a rain cover."
                reply.update(id=frame["id"], answer=answer, tokens=17)
            try:
                proc.stdin.write(json.dumps(reply) + "\n")
                proc.stdin.flush()
            except BrokenPipeError:
                return

    def exercise(self):
        owner = dict(tenant="default", username="tester")

        def agenda(action="read", **fields):
            return self.api("agenda", action=action, expected=owner, **fields)

        def chat(name, text):
            self.api("chat", id=name, input=text, radarOwner=owner)

        def entries():
            return {e["kind"]: e for e in agenda()["entries"]}

        self.wait_for("isolated Codex host", lambda: os.path.exists(".ratchet/default-codexStatus"))
        self.api("config", provider="codex", model="", token="", tools="read", steps="3")
        empty = agenda()
        require(empty["paired"] and not empty["mail"] and not empty["semantic"]
                and not empty["entries"], "Unexpected default grant")
        radar = self.api("radar", action="read", expected=owner)
        self.api("radar", action="enable", revision=radar["revision"], expected=owner)
        chat("before", "Do not import this previous turn.")
        args = dict(expected=owner, provider="gmail")
        link = self.api("mail", action="read", **args)
        login = dict(address="fixture@gmail.com", password="sample-app-password")
        linked = self.api("mail", action="link", revision=link["revision"], **args, **login)
        now = int(time.time()*1000)
        event = dict(id="b"*32, title="Private appointment", start=now+600000, end=now+1000000)
        cal = agenda("calendar", revision=agenda()["revision"], events=[event])
        require(entries()["calendar"]["status"] == "ready" and not self.requests
                and len(self.peer.headers_seen) == 1, "Unexpected side effects during import")
        agenda("settings", semantic=True, mail=True, zone="UTC", revision=cal["revision"])
        first = "My camera kit gets heavy on long walks."
        second = "Tomorrow's photo hike needs a lighter bag and I must check the reservation."
        chat("one", first)
        chat("ignored", "My password is an example.")
        chat("access", "Authorization: Bearer alpha")
        chat("key", "Test API_key = alpha")
        chat("secret", "Мой ключ доступа — пример")
        chat("two", second)
        self.wait_for("actionable mail", lambda: "mail" in entries(), timeout=45)
        self.kill()
        self.launch()
        require(self.peer.headers_seen == [(dict(login, provider="gmail"), None, None)]*2, "Unexpected mail request")
        require([e["title"] for e in agenda()["entries"] if e["kind"] == "mail"] == ["Invoice due tomorrow"],
                "Unwanted mail alarm")
        print("PASS  calendar lead time and opt-in mail processing across restart")
        self.wait_for("completed private work", lambda: entries().get("prepare", {}).get("status") == "ready", timeout=105)
        result = entries()
        require(len(self.requests) == 2, "Repeated planning or generation")
        require(all("memory" not in request for request in self.requests), "Unrequested topic sharing")
        require(all(r["new"] and len(r["sent"]) == 16 for r in self.requests[0]["messages"]),
                "Planning needs local dates and the fresh evidence boundary")
        for request in self.requests:
            require([r["text"] for r in request["messages"]] == [first, second]
                    and [r["conversation"] for r in request["messages"]] == [0, 1], "Wrong message attribution")
            require(all(v not in json.dumps(request) for v in [event["title"], "Invoice", login["password"],
                    "tester", "password", "previous turn"]), "Unrelated private data reached Codex")
        task = result["prepare"]
        require(result["remind"]["status"] == "queued" and "rain cover" in task["detail"]
                and task["sources"] == [dict(chat="one", text=first), dict(chat="two", text=second)],
                "Losing context, sources or due times")
        require("rain cover" not in json.dumps(self.api("messages", id="two"))
                and "Invoice due" not in json.dumps(self.api("state")), "Private results reached shared state")
        self.kill()
        self.launch()
        require(entries()["prepare"] == task, "Missing saved result")
        agenda("done", revision=agenda()["revision"], id=task["id"])
        require(entries()["prepare"]["status"] == "done", "Lost completion")
        self.api("deleteChat", id="one")
        require("prepare" not in entries() and "remind" in entries(), "Wrong source deletion boundary")
        self.api("mail", action="disconnect", revision=linked["revision"], **args)
        require("mail" not in entries(), "Retained headers after unlink")
        agenda("settings", semantic=False, mail=False, zone="UTC", revision=agenda()["revision"])
        require(list(entries()) == ["calendar"], "Disabled planning retained personal tasks")
        require(not agenda("calendar", events=[], revision=agenda()["revision"])["entries"], "Calendar not cleared")
        print("PASS  two chats, grounded task, Codex execution, reminders, consent and erasure")


if __name__ == "__main__":
    main(Agenda, Mail)

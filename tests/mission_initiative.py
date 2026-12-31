"""Drive a two-step private investigation through a pause and engine restart."""

from datetime import datetime, timedelta, timezone
import json
import os
from threading import Event

from mission_agenda import Agenda, Mail
from mission_soak import main, require


class Initiative(Agenda):
    steps = ["Check which kits fit the weight limit", "Recommend one kit and explain the tradeoff"]
    goal = "A long walk requires keeping the camera kit under 700 g."
    finding = "With the 480 g body, the prime totals 660 g. The zoom totals 790 g."
    answer = "Pack the prime. At 660 g it leaves 40 g spare but gives up the zoom's flexibility."

    def run(self):
        self.allow_late = Event()
        super().run()

    def plan(self):
        tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
        return dict(tasks=[
            dict(kind="remind", title="Check the bag", detail="Weigh the packed kit.",
                 priority="normal", due=tomorrow.strftime("%Y-%m-%d %H:%M"), refs=[1]),
            dict(kind="prepare", title="Pick a lens", detail=self.goal, steps=self.steps,
                 priority="high", due=0, refs=[0, 1])
        ])

    def script(self, proc):
        # Keep acknowledging heartbeats while the second step is in flight.
        pending = None
        for line in proc.stdout:
            frame = json.loads(line)
            reply = dict(ok=True)
            if "messages" in frame:
                system = frame["messages"][0]["content"]
                answer = "Understood."
                if "private planner" in system or "actual deliverable" in system:
                    self.requests.append(json.loads(frame["messages"][1]["content"]))
                    if len(self.requests) == 1:
                        answer = json.dumps(self.plan())
                    elif len(self.requests) == 2:
                        answer = self.finding
                    elif len(self.requests) == 3:
                        pending = frame["id"]
                        answer = None
                    else:
                        answer = self.answer
                if answer:
                    reply.update(id=frame["id"], answer=answer, tokens=17)
            elif pending and frame.get("active") == pending and self.allow_late.is_set():
                reply.update(id=pending, answer="Stale draft", tokens=17)
                pending = None
            try:
                proc.stdin.write(json.dumps(reply) + "\n")
                proc.stdin.flush()
            except BrokenPipeError:
                return

    def exercise(self):
        owner = dict(tenant="default", username="tester")

        def read(op="agenda"):
            return self.api(op, action="read", expected=owner)

        def edit(action, op="agenda", **args):
            return self.api(op, action=action, expected=owner, revision=read(op)["revision"], **args)

        def chat(name, text):
            self.api("chat", id=name, input=text, radarOwner=owner)

        self.wait_for("paired test host", lambda: os.path.exists(".ratchet/default-codexStatus"))
        self.api("config", provider="codex", model="", token="", tools="read", steps="3")
        edit("enable", op="radar")
        edit("settings", semantic=True, memory=False, mail=False, zone="UTC")
        first = "My camera weighs 480 g. I own a 180 g prime and a 310 g zoom."
        second = "Tomorrow I need to check my bag. I have to keep the kit under 700 g."
        chat("closet", first)
        chat("other", "My password is a test string.")
        chat("walk", second)
        self.wait_for("the second step", lambda: len(self.requests) >= 3, timeout=110)
        task, reminder = read()["entries"]
        require(task["status"] == "queued" and task["priority"] == "high" and task["goal"] == self.goal
                and task["steps"] == [dict(title=self.steps[0], result=self.finding), dict(title=self.steps[1])]
                and task["sources"] == [dict(chat="closet", text=first), dict(chat="walk", text=second)]
                and reminder["kind"] == "remind", "Missing evidence, priority or checkpoint")
        paused = edit("pause", id=task["id"])["entries"][0]
        require(paused["status"] == "paused", "The worker cannot be paused")
        self.allow_late.set()
        self.wait_for("late answer", lambda: not os.path.exists(".ratchet/default-codexRequest"))
        require(read()["entries"][0] == paused, "Late answer overwrote paused work")
        self.kill()
        self.launch()
        require(read()["entries"][0] == paused, "Restart forgot the checkpoint")
        edit("resume", id=task["id"])
        self.wait_for("final result", lambda: read()["entries"][0]["status"] == "ready", timeout=45)
        complete = read()["entries"][0]
        require(complete["steps"][1]["result"] == self.answer and complete["detail"] == self.answer
                and complete["goal"] == self.goal, "Synthesis replaced the original goal or went missing")
        planner, start, interrupted, resumed = self.requests
        require(not start["previous"] and not start["final"] and start["step"] == self.steps[0]
                and interrupted == resumed and resumed["step"] == self.steps[1] and resumed["final"]
                and resumed["previous"] == paused["steps"][:1], "Wrong step context after resume")
        for request in self.requests:
            require([m["text"] for m in request["messages"]] == [first, second]
                    and not any(s in json.dumps(request) for s in
                                ["password", "tester", task["id"], "Stale draft", "closet", "memory"]),
                    "Unrelated or stale private data reached Codex")
        require(planner["existingTitles"] == [] and not self.peer.headers_seen, "Unexpected private context")
        require(self.answer not in json.dumps(self.api("messages", id="walk")), "Private work in shared chat")
        print("PASS  two chats, grounded steps, pause during dispatch, stale result rejection and restart")
        chat("walk", "Please cancel this task.")
        require(read()["entries"][1]["status"] == "paused", "A withdrawn reminder stayed active")
        self.api("deleteChat", id="closet")
        only, = read()["entries"]
        require(only["id"] == reminder["id"], "Deleting evidence retained private findings")
        edit("settings", semantic=False, memory=False, mail=False, zone="UTC")
        require(not read()["entries"] and len(self.requests) == 4, "Consent or request cap failure")
        print("PASS  explicit withdrawal, source deletion, no external actions and bounded requests")


if __name__ == "__main__":
    main(Initiative, Mail)

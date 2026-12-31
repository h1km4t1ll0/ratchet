"""Cross-chat learning with a real worker and fake Codex, headlines and Scout."""

import json
import os
import time
from uuid import uuid4

from mission_agenda import Agenda, Mail
from mission_soak import main, require


class Discovery(Mail):
    def do_GET(self):
        if self.path == "/radar":
            return self.respond(dict(hits=[dict(title="Astronomy film tricks", objectID="218",
                                                points=80, created_at_i=int(time.time()) - 90)]))
        if self.path == "/health":
            return self.respond({})
        self.send_error(404)

    def do_POST(self):
        if self.path != "/search":
            self.send_error(404)
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.searches.append((body, self.headers.get("Cookie"), self.headers.get("Authorization")))

        def article(path, title):
            return dict(site="example.org", title=title, url="https://example.org/" + path,
                        excerpt="A field guide to the techniques used by photographers.", created_at_i=0)

        self.respond(dict(route="web", hits=[
            article("repeat", "Street photography film tricks"),
            article("unrelated", "Street food in Lisbon"),
            article("studio", "Street photography (STUDIO) techniques"),
            article("field", "Street photography in low light")
        ]))


class Interests(Agenda):
    def run(self):
        self.peer.searches = []
        os.environ["RATCHET_TLS"] = f"http://127.0.0.1:{self.peer.server_port}"
        os.environ["RATCHET_DISCOVERY"] = os.environ["RATCHET_TLS"]
        super().run()

    def plan(self):
        return dict(tasks=[], watch=dict(query="street photography", refs=[1, 0]))

    def exercise(self):
        owner = dict(tenant="default", username="tester")

        def read(op):
            return self.api(op, action="read", expected=owner)

        def edit(op, action, **args):
            return self.api(op, action=action, expected=owner, revision=read(op)["revision"], **args)

        def chat(name, text):
            self.api("chat", id=name, input=text, radarOwner=owner)

        def learned():
            return [item for item in read("radar")["items"] if item.get("learned")]

        def posts():
            return [item for item in read("inbox")["messages"] if item.get("learned")]

        self.wait_for("paired test host", lambda: os.path.exists(".ratchet/default-codexStatus"))
        self.api("config", provider="codex", model="", token="", tools="read", steps="3")
        edit("radar", "enable")
        chat("older", "I like astronomy.")
        self.wait_for("a rateable article", lambda: read("radar")["items"][0].get("url"), timeout=55)
        prior, = read("radar")["items"]
        edit("radar", "vote", item=prior["id"], url=prior["url"], useful=False)
        edit("radar", "preference", item=prior["id"], preference=dict(mode="boost", term="Zenith"))
        require(not read("agenda")["memory"], "Memory sharing should start off")
        edit("agenda", "settings", semantic=True, memory=True, mail=False, zone="UTC")
        first = "Most weekends I work on street scenes with my camera."
        second = "My evening photography practice is about candid city portraits."
        chat("walk", first)
        chat("practice", second)
        self.wait_for("one long-term interest", learned, timeout=100)
        watch, = learned()
        require(watch["query"] == "street photography" and watch["firstChat"] == "walk"
                and watch["chat"] == "practice" and watch["firstSource"] == first and watch["source"] == second,
                "Lost the two source messages or their order")
        request, = self.requests
        require(request["memory"] == [dict(topic="astronomy", useful=0, skipped=1, ignored=0)]
                and "film tricks" not in json.dumps(request) and prior["url"] not in json.dumps(request)
                and "I like astronomy" not in json.dumps(request) and "Zenith" not in json.dumps(request),
                "Unbounded or incorrect long-term memory")
        rule = dict(mode="hide", term="Studio")
        edit("radar", "preference", item=watch["id"], preference=rule)
        corrected, = learned()
        require(corrected["preference"] == rule and not corrected["web"] and corrected["query"] == watch["query"],
                "A private correction changed the search")
        require(not self.peer.searches and not posts(), "Learning granted web access")
        print("PASS  two chats, historical ratings and separate consent for browsing")
        edit("radar", "scout", enabled=True, hour=0, zone="UTC")
        self.kill()
        self.launch()
        self.wait_for("a private article", posts, timeout=65)
        message, = posts()
        searches = [s for s in self.peer.searches if s[0].get("query") != "astronomy"]
        require(searches == [(dict(query="street photography", mode="scout"), None, None)],
                "Scout received extra requests, context or credentials")
        require(message["url"] == "https://example.org/field" and message["alternatives"] == []
                and message["firstSource"] == first and message["source"] == second,
                "Unrelated or explicitly disliked material reached the inbox")
        brain = self.api("radar", action="brain", expected=owner)
        record, = [i for i in brain["items"] if i["id"] == watch["id"]]
        require(record["preference"] == rule and record["activity"][0]["hidden"] == 1
                and "studio" not in json.dumps([message, record["activity"]]).lower()
                and "preference" not in message, "Lost the rule or exposed it in a delivery or log")
        require(len(self.requests) == 1 and not read("agenda")["entries"], "Unexpected extra model job")
        require("example.org" not in json.dumps(self.api("messages", id="practice")), "Shared thread leakage")
        # A standalone change of plan in another conversation needs no second planner job.
        cancel = "Please stop tracking street photography."
        chat("other", cancel)
        paused, = learned()
        require(paused["intentPaused"] and paused["intentReason"] == "cancelled" and paused["intentChat"] == "other"
                and paused["intentSource"] == cancel and paused["nextRun"] == 0 and not paused["scout"]
                and posts() == [message], "Cancellation lost its source or changed an existing delivery")
        changed_rule = dict(mode="lower", term="Indoor")
        edit("radar", "preference", item=watch["id"], preference=changed_rule)
        held, = learned()
        require(held["intentPaused"] and held["intentSource"] == cancel and held["firstSource"] == first
                and held["source"] == second and not held["scout"], "An edit resumed the topic or lost its evidence")
        edit("inbox", "reply", input="my interests", id=message["id"], nonce=str(uuid4()))
        answer = posts()[0]["replies"][-1]["answer"].lower()
        require("astronomy" in answer and "street photography" not in answer and "indoor" not in answer,
                "A paused topic or private rule became an active interest")
        edit("radar", "resumeInterest", item=watch["id"])
        resumed, = learned()
        require(not resumed["intentPaused"] and "intentSource" not in resumed and resumed["scout"]
                and resumed["preference"] == changed_rule and resumed["query"] == watch["query"],
                "Explicit resume did not restore the existing schedule")
        budget = "My budget for street photography is now 600 USD."
        chat("cost", budget)
        limited, = learned()
        require(limited["intentPaused"] and limited["intentReason"] == "budget" and limited["intentChat"] == "cost"
                and limited["intentSource"] == budget and limited["query"] == watch["query"]
                and not limited["scout"] and limited["nextRun"] == 0, "A new budget changed the search or lost its source")
        edit("radar", "resumeLocal", item=watch["id"])
        local, = learned()
        require(read("radar")["scout"] and not local["intentPaused"] and "intentSource" not in local
                and not local["web"] and not local["scout"] and local["nextRun"] == 0
                and local["query"] == watch["query"] and local["preference"] == changed_rule,
                "Local resume inherited Scout or changed the approved topic")
        edit("radar", "scout", enabled=False, hour=0, zone="UTC")
        chat("car", "Хочу купить Toyota Camry.")
        changed = "Пока отложил покупку Камри."
        chat("trip", changed)
        car, = [item for item in read("radar")["items"] if item["query"] == "toyota camry"]
        require(car["intentPaused"] and car["intentReason"] == "postponed" and car["intentSource"] == changed
                and car["intentChat"] == "trip" and not car["web"], "The model alias did not match the purchase")
        edit("radar", "resumeLocal", item=car["id"])
        chat("mixed", "I like sailing. I already bought a Camry.")
        chat("goal", "I love fishing. My goal for Camry changed.")
        chat("quote", "I love pottery. 'My goal for Camry changed.'")
        chat("hint", "What if I bought Rust?")
        profile = read("radar")
        preview = self.api("radarHistory", cursor="", expected=owner, revision=profile["revision"])
        require(not any(row["chat"] in ("mixed", "goal", "quote", "hint") for row in preview["items"]),
                "A rejected turn became a follow suggestion during history review")
        items = profile["items"]
        require({item["id"] for item in items} == {prior["id"], watch["id"], car["id"]}
                and not any(item["intentPaused"] for item in items),
                "A mixed or quoted turn created a watch, a hint or a pause")
        purchase = "I already bought a Camry."
        chat("receipt", purchase)
        bought, = [item for item in read("radar")["items"] if item["id"] == car["id"]]
        require(bought["intentPaused"] and bought["intentReason"] == "purchased"
                and bought["intentSource"] == purchase and bought["intentChat"] == "receipt"
                and bought["query"] == car["query"] and bought["source"] == car["source"]
                and not bought["web"] and not bought["scout"], "Purchase lost its evidence or changed the original query")
        require(len(self.requests) == 1
                and [s for s in self.peer.searches if s[0].get("query") != "astronomy"] == searches,
                "A correction triggered a planner or browser request")
        print("PASS  title rule, cancellation, budget, local resume, mixed turns, postponement and purchase")
        edit("agenda", "settings", semantic=True, memory=False, mail=False, zone="UTC")
        car, = [item for item in read("radar")["items"] if item["id"] == car["id"]]
        require(car["intentPaused"] and "intentSource" not in car, "Opt-out restored work or retained evidence")
        edit("radar", "dismiss", item=car["id"])
        require(not posts() and not learned() and len(read("radar")["items"]) == 1, "Wrong erasure scope")
        print("PASS  restart, one relevant result, private delivery, feedback veto and opt-out")


if __name__ == "__main__":
    main(Interests, Discovery)

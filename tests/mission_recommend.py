"""Replay votes through the checked engine, private inbox and disposable database."""
import json
import os
import time
from uuid import uuid4

from mission_radar import Feed
from mission_soak import Soak, main, post, require


class Recommendations(Feed):
    def respond(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != "/radar":
            return super().do_GET()
        self.server.reads.append((self.path, self.headers.get("Authorization"),
                                  self.headers.get("Cookie"), self.headers.get("Content-Length")))
        now = int(time.time())

        def story(identifier, title, points, age=60):
            return dict(title=title, objectID=str(identifier), points=points, created_at_i=now - age)

        # The primary candidates use the real votes and scheduler on every pass.
        hits = [story(101, "Photography film lighting", 100), story(201, "Gardening celebrity trends", 100),
                story(301, "Sailing offshore tactics", 100)]
        if self.server.round == 1:
            # Recency would break this tie against the more specific title.
            hits += [story(100, "Photography highlights", 100, 30)]
        if self.server.round == 2:
            hits += [
                story(102, "Photography film at sunrise", 20), story(103, "Photography portraits", 88),
                story(202, "Gardening celebrity profiles", 100), story(203, "Gardening herbs", 40),
                story(104, "Photography film tutorials", 500, 172801),
                story(105, "Photography film lighting", 500),  # different URL, already rated title
                story(106, "Photography film tutorial", 4),
                # Only a shared concept links "darkroom" to the earlier
                # photography vote. The generic story leads on points.
                story(401, "Cinema highlights", 40), story(402, "Cinema darkroom techniques", 36),
                # Opposite rules on the same word must each reverse a 20-point
                # score gap. A substring match would affect both candidates.
                story(601, "Knitting woolen socks", 100), story(602, "Knitting with WOOL: a guide", 20),
                story(603, "Knitting wool scarves", 100, 172801),
                story(611, "Weaving with wool", 100), story(612, "Weaving woolen blankets", 20),
                story(621, "Crochet with wool", 20),
            ]
            for index, name in enumerate(["Astronomy", "Geology", "Stargazing"]):
                hits += [story(410 + index, name + " film", 20), story(420 + index, name + " guide", 80)]
            for index, name in enumerate(["Drawing", "Design", "Chalk", "Craft", "Sculpture"]):
                hits += [story(510 + index, name + " offshore", 36)]
                if name != "Craft":
                    hits += [story(520 + index, name + " indoors", 32)]
        if self.server.round == 3:
            hits += [
                story(107, "Photography film landscapes", 52),
                story(108, "Photography portraits", 40),
                story(109, "Photography celebrity profiles", 100),
                story(110, "Photography postcards", 500, -3600),
            ]
        self.respond(dict(hits=hits))

    def do_POST(self):
        if self.path != "/rpc/ratchet":
            return super().do_POST()
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        result, _ = post("dbapi:3000", self.path, data)
        if data["op"] == "radar-due" and self.server.round == 2:
            jobs = json.loads(result["value"])
            # Replay elapsed time and a pre-upgrade row in this response only.
            # The writes and the feedback behind the photography watch are real.
            for job in jobs:
                query = job["query"]
                if query == "photography":
                    self.server.history = job["history"]
                if query == "geology":
                    for example in job["history"]:
                        example["age"] = 120 * 86400
                if query == "stargazing":
                    for example in job["history"]:
                        example.pop("age", None)
                if query in ("drawing", "design", "chalk", "craft", "sculpture"):
                    job["ignored"] = [dict(self.server.exposure, opened=query == "chalk", responded=False,
                                           age=86399 if query == "design" else 86400)]
                    if query == "sculpture":
                        job["passive"] = False
            result["value"] = json.dumps(jobs)
        self.respond(result)


class Recommend(Soak):
    def run(self):
        origin = f"http://127.0.0.1:{self.peer.server_port}"
        self.db_url = origin + "/rpc/ratchet"
        os.environ["RATCHET_TLS"] = origin
        self.peer.reads, self.peer.searches, self.peer.history = [], [], []
        self.peer.probes = 0
        self.peer.round = 1
        self.peer.answers = ["Understood."] * 16
        self.launch(first=True)
        self.api("config", provider="local", model="fixture", toolProtocol="native",
                 token="", tools="read", steps="2")
        owner = dict(tenant="default", username="tester")

        def read(op):
            return self.api(op, action="read", expected=owner)

        def edit(op, action, **args):
            return self.api(op, action=action, expected=owner, revision=read(op)["revision"], **args)

        def inbox():
            return {card["query"]: card for card in read("inbox")["messages"] if card["vote"] == 0}

        def watch(names):
            for name in names:
                self.api("chat", id=name, input="I like " + name + ".", radarOwner=owner)

        def vote(card, value):
            # Votes are one-shot writes on a card, independent of concurrent
            # inbox deliveries. Settings edits require the collection revision.
            self.api("inbox", action="vote", expected=owner, id=card["id"], vote=value)

        def expect(cards, topic, key):
            card = cards[topic]
            require(card["url"].endswith("?id=" + str(key)), f"Unexpected {topic} result: {card['title']}")
            return card["reason"]

        def rankings(cards):
            profile = self.api("radar", action="brain", expected=owner)
            require(profile["rankRatings"] is True, "Lost the rating setting after restart")
            bounds = dict(semantic=(0, 6), pairwise=(-12, 12), context=(-6, 6),
                          explore=(0, 4), pairs=(0, 225), votes=(0, 30))
            receipts = {}
            for item in profile["items"]:
                topic = item["query"]
                card = cards[topic]
                latest = item["activity"][0]
                require(latest["title"] == card["title"] and latest["reason"] == card["reason"],
                        f"Attributed another result's ranking to {topic}")
                ranking = latest["ranking"]
                require(ranking.keys() == bounds.keys() and all(
                    type(ranking[k]) is int and lo <= ranking[k] <= hi for k, (lo, hi) in bounds.items()),
                    f"Unbounded scores or private training data in {topic} activity")
                receipts[topic] = ranking
            return receipts

        require(edit("radar", "enable")["rankRatings"] is True, "Ratings did not default on")
        edit("inbox", "passive", enabled=True)
        watch(["photography", "gardening", "sailing"])
        self.wait_for("three cold-start matches", lambda: len(inbox()) == 3, timeout=60)
        first = inbox()
        require("ratings" not in expect(first, "photography", 101), "Invented a preference at cold start")
        expect(first, "gardening", 201)
        cold = rankings(first)
        require(cold["photography"] == dict(semantic=6, pairwise=0, context=0, explore=0, pairs=0, votes=0),
                "Cold start lost title evidence or invented a vote")
        exposed = first["sailing"]
        self.api("inbox", action="expose", expected=owner, id=exposed["id"])
        self.peer.exposure = {key: exposed[key] for key in ("query", "site", "title")}
        vote(first["photography"], 1)
        vote(first["gardening"], -1)
        watch(["astronomy", "geology", "stargazing", "drawing", "design", "chalk", "craft", "sculpture", "cinema"])
        rules = {"knitting": "boost", "weaving": "lower", "crochet": "lower"}
        watch(rules)
        ids = {item["query"]: item["id"] for item in read("radar")["items"]}
        calls = len(self.peer.arrivals)
        for topic, mode in rules.items():
            edit("radar", "preference", item=ids[topic], preference=dict(mode=mode, term="Wool"))
        require(all(not item["web"] for item in read("radar")["items"]), "A title rule granted web access")
        self.kill()
        self.peer.round = 2
        self.launch()
        self.wait_for("personalized matches", lambda: len(inbox()) == 12 + len(rules), timeout=60)
        second = inbox()
        require(len(self.peer.history) == 2 and all(0 <= row["age"] < 300 for row in self.peer.history),
                "Missing vote timestamps or trained on a mere exposure")
        reason = expect(second, "photography", 102)
        require("ratings" in reason and "“film”" in reason and "lighting" not in reason,
                "Missing matched term or exposed an unrelated private detail")
        expect(second, "gardening", 203)
        expect(second, "astronomy", 410)
        expect(second, "geology", 421)
        expect(second, "stargazing", 412)
        learned = rankings(second)
        ranked = learned["photography"]
        require(ranked["votes"] == 2 and ranked["pairs"] == 1 and ranked["pairwise"] > 0
                and ranked["context"] > 0 and ranked["explore"] == 0, "Missing learned preference")
        transfer = expect(second, "cinema", 402)
        require("rated useful" in transfer and "film" not in transfer and "photography" not in transfer.lower()
                and learned["cinema"]["context"] > 0 and learned["cinema"]["semantic"] == 0,
                "Cross-chat transfer failed or exposed the training example")
        print("PASS  inbox feedback, negative evidence, decayed and legacy votes, cross-topic attribution")
        expect(second, "drawing", 520)
        expect(second, "design", 511)
        expect(second, "chalk", 512)
        expect(second, "sculpture", 514)
        require("unanswered" in expect(second, "craft", 513), "Silence vetoed or hid an eligible result")
        print("PASS  opted-in silence changes order only after a day and never vetoes the only hit")
        raised = expect(second, "knitting", 602)
        require("title rule" not in expect(second, "weaving", 612), "Applied a rule to part of a word")
        lowered = expect(second, "crochet", 621)
        require("title rule raised" in raised and "title rule lowered" in lowered,
                "Missing rule attribution or lower vetoed the only eligible result")
        require("wool" not in (raised + lowered).lower() and all("preference" not in card for card in second.values()),
                "Private rule copied to a recommendation")
        require(all(not any(learned[topic].values()) for topic in ("knitting", "crochet")),
                "Learned ranking interfered with a protected title")
        print("PASS  per-topic title rules, whole words, freshness and private explanations across restart")

        # Opposite fresh votes on film now cancel. A new angle can win
        # a close contest, but the high-scoring disliked term stays down.
        vote(second["photography"], -1)
        self.kill()
        self.peer.round = 3
        self.launch()
        self.wait_for("exploratory match", lambda: "photography" in inbox(), timeout=60)
        third = inbox()
        reason = expect(third, "photography", 108)
        require("New angle" in reason and "“portraits”" in reason, "Unexplained exploration")
        explored = rankings(third)["photography"]
        require(explored["votes"] == 3 and explored["pairs"] == 2 and explored["explore"] > 0,
                "Exploration missing from the delivered result's private receipt")
        before, messages = read("radar"), read("inbox")
        require('"ranking"' not in json.dumps([before, messages])
                and all("pairwise" not in p and "rankRatings" not in p for p in self.peer.prompts),
                "Brain ranking reached polling, inbox or model context")
        changed = edit("radar", "rankRatings", enabled=False)
        require(changed["rankRatings"] is False and changed["revision"] != before["revision"]
                and changed["items"] == before["items"] and not changed["scout"] and not changed["instant"],
                "Disabling ratings changed title rules, evidence or search permissions")
        brain = self.api("radar", action="brain", expected=owner)
        require(brain["rankRatings"] is False and read("radar")["rankRatings"] is False
                and read("inbox") == messages and messages["passive"], "Opt-out changed messages or silence consent")
        reply = self.api("inbox", action="reply", expected=owner, id=third["cinema"]["id"],
                         input="less like this", nonce=str(uuid4()), revision=messages["revision"])
        rated = next(card for card in reply["messages"] if card["id"] == third["cinema"]["id"])
        require(rated["vote"] == -1 and "turned off" in rated["replies"][-1]["answer"],
                "A private reply promised to rank by disabled feedback")
        print("PASS  cold-start relevance, learned concept transfer, private receipts and independent opt-out")
        require(len(self.peer.arrivals) == calls and not self.peer.searches, "A private preference left the engine")
        require(self.peer.reads and all(row == ("/radar", None, None, "0") for row in self.peer.reads),
                "The common feed received private data")
        edit("radar", "reset")
        require(not read("inbox")["messages"] and not read("radar")["items"], "Reset left personal examples")
        print("PASS  bounded exploration, restart, stale and duplicate rejection, reset and no extra calls")


if __name__ == "__main__":
    main(Recommend, Recommendations)

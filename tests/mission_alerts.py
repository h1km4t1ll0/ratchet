"""Exercise the verified scheduler and ranker with an intentionally noisy browser."""
from collections import Counter
import json
import os
import time

from mission_radar import Feed
from mission_soak import Soak, main, require


class Search(Feed):
    def do_POST(self):
        if self.path != "/search":
            return super().do_POST()
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.searches.append((data, self.headers.get("Authorization"), self.headers.get("Cookie")))
        now = self.server.stamp

        def page(title, slug, stamp):
            return dict(site="example.org", title=title, url="https://example.org/" + slug,
                        excerpt="A field report on how to photograph shadows and light at the right moment.",
                        created_at_i=stamp)

        query = data.get("query")
        hits = []
        route = "web"
        if query == "solar eclipse diagrams explained":
            hits = [page("Solar eclipse diagrams explained", "old", now - 604800),
                    page("Solar eclipse diagrams explained", "future", now + 86400),
                    page("Solar eclipse diagrams explained", "undated", 0)]
        elif query == "solar eclipse":
            hits = [page("Lunar eclipse", "wrong", now),
                    page("Solar eclipse photography guide", "good", now - 30),
                    page("Solar eclipse predictions", "stale", now - 864000),
                    page("Solar eclipse map", "second", now - 1200)]
        elif query == "astronomy":
            hits = [page("Astronomy discoveries", "direct", now - 300)]
        elif query == "birdwatching":
            hits = [page("Birdwatching (SPONSORED) binocular guide", "optics", now - 60),
                    page("Sponsored birdwatching tours", "tours", now - 120)]
        elif query == "street photography news":
            hits = [page("Street photography in winter", "winter", now - 60)]
        elif query == "toyota camry":
            route = "cars"
        body = json.dumps(dict(route=route, hits=hits)).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Alerts(Soak):
    def run(self):
        os.environ["RATCHET_TLS"] = f"http://127.0.0.1:{self.peer.server_port}"
        os.environ["RATCHET_DISCOVERY"] = os.environ["RATCHET_TLS"]
        self.peer.reads, self.peer.searches = [], []
        self.peer.probes = 0
        self.peer.answers = ["Understood."] * 8
        self.peer.stamp = int(time.time()) - 10
        self.launch(first=True)
        self.api("config", provider="local", model="fixture", toolProtocol="native",
                 token="", tools="read", steps="2")
        owner = dict(tenant="default", username="tester")

        def radar():
            return self.api("radar", action="read", expected=owner)

        def edit(action, **args):
            return self.api("radar", action=action, expected=owner, revision=radar()["revision"], **args)

        def posts():
            items = self.api("inbox", action="read", expected=owner)["messages"]
            return {item["query"]: item for item in items}

        require(radar()["instant"] is False, "Instant mode defaulted on")
        edit("enable")
        enabled = edit("scout", enabled=True, instant=True, hour=23, zone="UTC")
        require(enabled["instant"], "No grant")
        # A dry one-word search normally permits a retry with "news".
        # Hiding both fresh matches must end this check with one request.
        self.api("chat", id="birds", input="I like birdwatching.", radarOwner=owner)
        birds, = radar()["items"]
        rule = dict(mode="hide", term="Sponsored")
        edit("preference", item=birds["id"], preference=rule)
        for idx, text in enumerate(["I love solar eclipse diagrams explained.", "I enjoy street photography.",
                                    "I like astronomy.", "Думаю купить Toyota Camry"]):
            self.api("chat", id="alert" + str(idx), input=text, radarOwner=owner)
        require(len(radar()["items"]) == 5, "Unexpected watches")
        # A retry changes only the search phrase. Its result must retain
        # the original watch's private title rule and evidence.
        eclipse = next(i for i in radar()["items"] if i["query"] == "solar eclipse diagrams explained")
        edit("preference", item=eclipse["id"], preference=dict(mode="boost", term="guide"))
        model_calls = len(self.peer.arrivals)
        self.wait_for("three private results", lambda: len(posts()) == 3, timeout=90)
        self.wait_for("all checks complete", lambda: all(i["checked"] for i in radar()["items"]), timeout=60)
        require(len(self.peer.arrivals) == model_calls, "Rewriting used a model")
        require(not self.peer.reads, "Public alerts contacted unrelated feeds")
        for body, auth, cookie in self.peer.searches:
            require(set(body) == {"mode", "query"} and body["mode"] == "instant"
                    and auth is None and cookie is None, "Unexpected browser disclosure")
        expected = ["solar eclipse diagrams explained", "solar eclipse", "astronomy",
                    "street photography", "street photography news", "toyota camry", "birdwatching"]
        require(Counter(r[0]["query"] for r in self.peer.searches) == Counter(expected), "Wrong search budget")
        cards = posts()
        first = cards[expected[0]]
        require(first["matchedQuery"] == expected[1] and first["url"].endswith("/good")
                and first["publishedAt"] == (self.peer.stamp - 30)*1000, "Incorrect primary attribution")
        second, = first["alternatives"]
        require(second["url"].endswith("/second") and second["publishedAt"] == (self.peer.stamp - 1200)*1000,
                "Invalid alternative or stale article reached the user")
        require(cards["street photography"]["matchedQuery"] == "street photography news"
                and cards["astronomy"]["url"].endswith("/direct"), "Incorrect short topic search")
        require(all("activity" not in i for i in radar()["items"]), "Journal leaked to polling")
        def journal():
            return {i["query"]: i["activity"] for i in self.api("radar", action="brain", expected=owner)["items"]}
        logs = journal()
        entry, = logs[expected[0]]
        require(entry["candidates"] == 7 and entry["matches"] == 2 and entry["matchedQuery"] == "solar eclipse"
                and entry["site"] == "example.org" and entry["route"] == "web", "Inaccurate search history")
        require(entry["query"] == expected[0] and entry["title"] == first["title"]
                and entry["reason"] == first["reason"] and "title rule raised" in first["reason"]
                and "guide" not in first["reason"].lower(), "Retry lost the rule or exposed its term")
        require(entry["ranking"] == dict(semantic=0, pairwise=0, context=0, explore=0, pairs=0, votes=0),
                "Invented a learned adjustment on a protected retry")
        require(all(("ranking" in check) == (check["matches"] > 0) for log in logs.values() for check in log),
                "Missing winner receipt or attributed scores to an empty search")
        require('"ranking"' not in json.dumps([radar(), cards])
                and all("pairwise" not in p and "rankRatings" not in p for p in self.peer.prompts),
                "Ranking details disclosed outside the private journal")
        require(logs["toyota camry"][0]["matches"] == 0, "Empty attempt missing")
        hidden, = logs["birdwatching"]
        require(hidden["candidates"] == hidden["hidden"] == 2 and hidden["matches"] == 0
                and "matchedQuery" not in hidden and "birdwatching" not in cards, "Hidden results triggered delivery")
        require("sponsored" not in json.dumps([logs, cards, self.peer.prompts, self.api("messages", id="birds"),
                                               self.api("state")]).lower(), "Private title rule leaked")
        require(all("example.org" not in json.dumps(self.api("messages", id="alert" + str(n))) for n in range(4)),
                "Result leaked to ordinary chats")
        print("PASS  immediate delivery, measured freshness and one scoped retry per empty search")
        checked = next(item for item in radar()["items"] if item["id"] == birds["id"])
        require(checked.pop("preference") == rule and checked["nextRun"] > checked["checked"],
                "Missing rule or instant check did not advance")
        edit("preference", item=birds["id"], preference=None)
        settings = radar()
        disabled = edit("rankRatings", enabled=False)
        require(disabled["rankRatings"] is False and disabled["items"] == settings["items"]
                and disabled["instant"] and disabled["scout"], "Opt-out changed existing grants or topic rules")
        self.kill()
        self.launch()
        require(posts() == cards and radar()["instant"], "Restart changed attribution or delivery")
        require(radar()["rankRatings"] is False, "Restart restored rating-based ranking")
        require(journal() == logs, "Restart lost search history")
        cleared = next(item for item in radar()["items"] if item["id"] == birds["id"])
        require(cleared == checked and len(self.peer.searches) == len(expected) and len(self.peer.arrivals) == model_calls,
                "Clearing a rule changed the watch, schedule or request budget")
        print("PASS  all hits hidden without a retry, private counts and durable rule removal")
        edit("scout", enabled=False, hour=23, zone="UTC")
        require(not radar()["instant"] and not radar()["scout"], "Did not stop alerts")
        print("PASS  no car fallback, no model call, saved receipts and revocation")


if __name__ == "__main__":
    main(Alerts, Search)

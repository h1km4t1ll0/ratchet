"""Use the verified engine and real database. Only the headlines and model are fixtures."""

import json
import os
import time

from mission_soak import Fixture, Soak, main, require


class Feed(Fixture):
    def do_GET(self):
        self.server.reads.append((self.path, self.headers.get("Authorization"),
                                  self.headers.get("Cookie"), self.headers.get("Content-Length")))
        if self.path != "/radar":
            self.send_error(404)
            return
        now = int(time.time())

        def story(name, identifier, points, age=600):
            return dict(title=name, objectID=identifier, points=points, created_at_i=now - age)

        stories = [
            story("Postgres plans explained", "123", 8),
            story("PostgreSQL one year later", "721", 62),
            story("Old PostgreSQL notes", "654", 200, 172810),
            story("PostgreSQL release tomorrow", "203", 400, -3600),
            story("Trust and verification", "501", 500),
            story("Rust in production", "201", 4),
            story("Rust 1.0", "9&next=other", 110),
        ]
        body = json.dumps(dict(hits=stories)).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Radar(Soak):
    def run(self):
        os.environ["RATCHET_TLS"] = f"http://127.0.0.1:{self.peer.server_port}"
        self.peer.reads = []
        self.peer.answers = ["I am interested in Rust."] * 12
        self.launch(first=True)
        self.api("config", provider="local", model="fixture", toolProtocol="native",
                 token="", tools="read", steps="2")
        owner = dict(tenant="default", username="tester")

        def profile():
            return self.api("radar", action="read", expected=owner)

        def edit(action, **args):
            return self.api("radar", action=action, expected=owner, revision=profile()["revision"], **args)

        def chat(name, text, author=owner):
            self.api("chat", id=name, input=text, radarOwner=author)

        chat("before", "I am interested in Rust.")
        require(not profile()["enabled"] and not profile()["items"], "Observed before consent")
        edit("enable")
        require(self.api("me")["radarEnabled"], "Consent missing from the account")
        chat("unrelated", "I am not interested in Rust.")
        chat("wrong", "I am interested in Rust.", dict(owner, username="another"))
        require(not profile()["items"], "Used a negation, stale account or assistant reply")

        first = "Как ускорить запрос в PostgreSQL?"
        chat("first", first)
        chat("replay", first)
        hints = profile()["items"]
        require(len(hints) == 1 and hints[0]["status"] == "noticed", "A replay started a watch")
        chat("second", "Чем хорош Postgres для аналитики?")
        chat("explicit", "I'm interested in Rust.")
        require(len(profile()["items"]) == 2, "Expected two tracked topics")
        before = self.api("messages", id="second")
        calls = len(self.peer.arrivals)
        self.kill()
        self.launch()
        self.wait_for("a personal alert", lambda: any(
            row["status"] == "found" for row in profile()["items"]), timeout=60)
        items = {row["query"]: row for row in profile()["items"]}
        found = items["postgresql"]
        require(found["url"] == "https://news.ycombinator.com/item?id=721" and not found["seen"],
                "Expected only the highest ranked eligible story")
        require(found["firstSource"] == first and found["firstChat"] == "first" and found["chat"] == "second",
                "Missing source chain")
        require(items["rust"]["status"] == "watching", "Bad ID, substring or low score caused an alert")
        require(all(row == ("/radar", None, None, "0") for row in self.peer.reads)
                and self.peer.reads, "A query or credential went to the feed")
        require(len(self.peer.arrivals) == calls and before == self.api("messages", id="second"),
                "Checking the feed called a model or wrote to chat")
        require(found["id"] not in json.dumps(self.api("state")), "Published a private record")
        edit("seen", item=found["id"])
        self.api("deleteChat", id="first")
        require([i["query"] for i in profile()["items"]] == ["rust"], "Orphaned watch after deletion")
        edit("dismiss", item=items["rust"]["id"])
        chat("repeat", "I'm interested in Rust.")
        require(not profile()["items"], "Dismissed topic came back")
        edit("reset")
        require(not self.api("me")["radarEnabled"], "Could not disable Radar")
        print("PASS  private topic discovery, restart, source tracking and bounded headline delivery")


if __name__ == "__main__":
    main(Radar, Feed)

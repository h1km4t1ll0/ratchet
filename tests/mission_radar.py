"""Use the verified engine and real database with a scripted model, feed and browser."""

import json
import os
import time
from http.client import HTTPConnection
from uuid import uuid4

from mission_soak import Fixture, Soak, main, require


def car_listings():
    def listing(identifier, year, price):
        amount = f"{price:,}".replace(",", " ")
        return dict(site="auto.drom.ru", url=f"https://auto.drom.ru/moscow/toyota/camry/{identifier}.html",
                    title=f"Toyota Camry, {year} · {amount} ₽", excerpt="Москва · 124 401 км",
                    created_at_i=0, year=year, price=price,
                    priceMin=0, priceMax=2_500_000, yearMin=2018, yearMax=0)

    # The browser can return a stale price or repeat a listing. The engine
    # must independently enforce both bounds and keep three distinct URLs.
    first = listing(51000101, 2020, 2_020_000)
    return [
        listing(51000001, 2022, 2_500_001),
        listing(51000002, 2017, 1_900_000),
        first, first,
        listing(51000102, 2018, 1_800_000),
        listing(51000103, 2021, 2_500_000),
    ]


class Feed(Fixture):
    def do_GET(self):
        if self.path == "/health":
            self.server.probes += 1
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")
            return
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

    def do_POST(self):
        if self.path == "/unread":
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.server.mail.append((request, self.headers.get("Authorization"), self.headers.get("Cookie")))
            body = json.dumps(dict(messages=[dict(id="e"*64, title="Private header", sender="Tester",
                                                 date="Today", body="Forbidden field")])).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path != "/search":
            return super().do_POST()
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.searches.append((request, self.headers.get("Authorization"), self.headers.get("Cookie")))
        now = int(time.time())

        def result(identifier, title, days):
            return dict(site="news.google.com", title=title, excerpt="Example",
                        url="https://news.google.com/rss/articles/" + identifier,
                        created_at_i=now - days * 86400 - 60)

        candidates = [
            result("initial", "Street photography with film cameras", 0),
            result("city", "Street photography in Paris", 1),
            result("film", "Film cameras for street photography", 5),
            result("expired", "Film cameras and street photography", 10),
            result("irrelevant", "An unrelated film", 0),
            dict(result("bad", "Street photography", 0), url="https://other.invalid/private"),
        ]
        payload = dict(hits=candidates)
        if request == {"query": "astronomy", "mode": "scout"}:
            page = dict(site="www.nasa.gov", url="https://www.nasa.gov/astronomy/",
                        title="Astronomy", excerpt="An introduction to observing the night sky.", created_at_i=0)
            payload = dict(route="web", hits=[dict(page, title="Unrelated topic"),
                                              dict(page, url="https://other.invalid/private"), page])
        elif request.get("mode") == "scout":
            payload = dict(route="cars", hits=car_listings())
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Radar(Soak):
    def run(self):
        os.environ["RATCHET_TLS"] = f"http://127.0.0.1:{self.peer.server_port}"
        os.environ["RATCHET_DISCOVERY"] = os.environ["RATCHET_TLS"]
        os.environ["RATCHET_MAIL"] = os.environ["RATCHET_TLS"]
        self.peer.mail = []
        self.peer.reads = []
        self.peer.searches = []
        self.peer.probes = 0
        self.peer.answers = []
        self.launch(first=True)
        # A stale tab must receive the ordinary session-expired response
        # before the engine contacts the optional browser.
        anonymous = HTTPConnection("127.0.0.1:7000", timeout=5)
        try:
            anonymous.request("POST", "/api", json.dumps(dict(op="radar", action="read")),
                              {"Content-Type": "application/json", "X-Ratchet": "1"})
            response = anonymous.getresponse()
            require(response.status == 401 and json.loads(response.read()) == {"error": "AUTH"}
                    and self.peer.probes == 0, "Anonymous request reached Radar")
        finally:
            anonymous.close()
        print("PASS  expired session rejected before browser health check")
        self.api("config", provider="local", model="fixture", toolProtocol="native",
                 token="", tools="read", steps="2")
        owner = dict(tenant="default", username="tester")

        def profile():
            return self.api("radar", action="read", expected=owner)

        def edit(action, **args):
            return self.api("radar", action=action, expected=owner, revision=profile()["revision"], **args)

        def chat(name, text, author=owner):
            # Only a deliberate chat turn gets a model response. Extra calls
            # from a background search or an unexpected retry must fail.
            self.peer.answers.append("I am interested in Rust.")
            self.api("chat", id=name, input=text, radarOwner=author)
            require(len(self.peer.arrivals) == len(self.peer.answers),
                    f"Expected exactly one model call for chat {name}")

        def rejected(operation, **args):
            connection = HTTPConnection("127.0.0.1:7000", timeout=5)
            try:
                body = dict(op=operation, **args)
                connection.request("POST", "/api", json.dumps(body), {
                    "Content-Type": "application/json", "X-Ratchet": "1", "Cookie": self.cookie})
                response = connection.getresponse()
                require(response.status == 400 and "error" in json.loads(response.read()), "Allowed a stale or forged review")
            finally:
                connection.close()

        mail = dict(expected=owner, provider="gmail")
        credential = dict(address="fixture@gmail.com", password="fixture-app-password")
        mailbox = self.api("mail", action="read", **mail)
        require(mailbox["available"] and not mailbox["linked"] and not self.peer.mail, "Unexpected account")
        rejected("mail", action="link", revision="old", **mail, **credential)
        rejected("mail", action="prepare", revision=mailbox["revision"], **mail)
        rejected("mail", action="read", provider="gmail", expected=dict(owner, username="other"))
        linked_mail = self.api("mail", action="link", revision=mailbox["revision"], **mail, **credential)
        require(linked_mail["linked"] and linked_mail["address"] == credential["address"]
                and linked_mail["messages"][0]["title"] == "Private header", "Missing private header")
        self.kill()
        self.launch()
        stored = self.api("mail", action="read", **mail)
        require(stored["linked"] and not stored["messages"], "Lost link or persisted headers")
        refreshed = self.api("mail", action="refresh", revision=stored["revision"], **mail)
        require(refreshed["messages"] == linked_mail["messages"] and
                self.peer.mail == [(dict(credential, provider="gmail"), None, None)] * 2, "Wrong IMAP request")
        cleared = self.api("mail", action="disconnect", revision=refreshed["revision"], **mail)
        require(not cleared["linked"] and not cleared["address"], "Disconnect left a mailbox")
        for secret in (credential["password"], "Forbidden field"):
            require(secret not in json.dumps([linked_mail, stored, refreshed, cleared]), "Leaked a mail secret")
        require("Private header" not in json.dumps(self.api("state")), "Published mail to workspace")
        print("PASS  mail link, encrypted restart, limited headers, private refresh and disconnect")

        def inbox(action="read", **args):
            return self.api("inbox", action=action, expected=owner, **args)

        chat("hardware", "I love painting. Remove this reflection from the radar screen.")
        chat("ordinary", "I enjoy off-the-radar island tours.")
        chat("before", "I am interested in Rust.")
        chat("before2", "I love astronomy.")
        chat("before4", "Подумываю о Камри в Новосибирске до 2,5 млн ₽. Что есть в этом бюджете?")
        chat("before3", "How do I reset my password?")
        chat("retracted", "I love climbing. Keep this off Radar.")
        require(not profile()["enabled"] and not profile()["items"], "Observed before consent")
        edit("enable")
        previous = profile()
        require(previous["historyAvailable"] and not previous["items"], "Unexpected automatic import")
        review = dict(expected=owner, revision=previous["revision"])
        calls = len(self.peer.arrivals)
        choices = self.api("radarHistory", cursor="", **review)["items"]
        require([c["chat"] for c in choices] == ["before4", "before2", "before", "ordinary", "hardware"],
                "Review dropped an ordinary interest or exposed private input")
        require(choices[0]["query"] == "камри в новосибирске до 2,5 млн ₽", "Forwarded the follow-up question")
        selected = choices[1]
        require(selected["source"] == "I love astronomy." and selected["query"] == "astronomy"
                and not profile()["items"], "Preview changed a watch or lost provenance")
        rejected("radarFollow", event=selected["event"], query="malicious", **review)
        followed = self.api("radarFollow", event=selected["event"], **review)
        imported, = followed["items"]
        require(imported["chat"] == selected["chat"] and imported["source"] == selected["source"]
                and imported["query"] == selected["query"] and not imported["web"], "Wrong historical import")
        rejected("radarFollow", event=choices[2]["event"], **review)
        require(len(self.peer.arrivals) == calls and not self.peer.searches, "History review called a model or searched")
        edit("reset")
        edit("enable")
        print("PASS  local history preview across chats and explicit event-bound import")
        require(self.api("me")["radarEnabled"], "Consent missing from the account")
        chat("unrelated", "I am not interested in Rust.")
        chat("wrong", "I am interested in Rust.", dict(owner, username="another"))
        require(not profile()["items"], "Used a negation, stale account or assistant reply")
        for index, refusal in enumerate([
            "I love climbing. Keep this off the radar.",
            "I like photography. Please ignore that.",
            "I enjoy painting. Skip tracking it.",
            "Я люблю кино. Удали это из памяти.",
            "Я люблю театр. Пропусти эту тему.",
            "Looking for a Camry, keep it off radar.",
            "I need a Subaru, exclude this request from Radar.",
            "Хочу купить Мазду, прошу удалить это из интересов.",
            "I like garden ponds. Leave this out of Radar.",
            "I need an Audi, keep this request out of my recommendations.",
            "Clear this from my interests. I enjoy watercolor.",
            "Слежу за теннисом. Исключи эту тему из рекомендаций.",
            "Читаю про водопады. Отключи отслеживание этой темы.",
            "I love sailing. Ignore this blip on the radar screen. Disable tracking.",
            "I follow glider design. Remove this topic from the Radar screen.",
            "Увлекаюсь пейзажами. Убери эту тему на экране Радара.",
        ]):
            chat("withdrawn" + str(index), refusal)
        require(not profile()["items"], "Tracked an interest retracted within the same turn")
        print("PASS  same-turn tracking refusals across live and historical Radar suggestions")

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
        require(not self.peer.searches, "External search without permission")
        print("PASS  private topic discovery, restart, source tracking and bounded headline delivery")

        def result():
            return self.wait_for("a web result", lambda: next(
                (item for item in profile()["items"] if item["status"] == "found"), None), timeout=55)

        # Replay the same pool from a clean profile. Only the rating differs.
        for useful, expected in [(True, "film"), (False, "city")]:
            edit("enable")
            chat("private", "How do I reset my password?")
            require(not profile()["items"], "Kept a private question")
            chat("topic", "What is street photography?")
            chat("again", "What is street photography!")
            require(profile()["items"][0]["status"] == "noticed", "Punctuation promoted a watch")
            chat("more", "How do I learn street photography?")
            watch = profile()["items"][0]
            require(watch["status"] == "watching" and not watch["web"] and watch["rated"] == 0,
                    "Fresh topic inherited consent or votes")
            edit("web", item=watch["id"], enabled=True)
            calls = len(self.peer.arrivals)
            self.kill()
            self.launch()
            first = result()
            require(first["url"].endswith("/initial"), "Unexpected cold start")
            edit("seen", item=first["id"])
            require(profile()["items"][0]["rated"] == 0, "Reading trained the profile")
            edit("vote", item=first["id"], url=first["url"], useful=useful)
            self.kill()
            self.launch()
            next_hit = result()
            require(next_hit["url"].endswith("/" + expected) and next_hit["rated"] == 1,
                    "The saved rating did not change the ranking")
            require(next_hit["lastVote"] == (1 if useful else -1), "Incorrect rating receipt")
            require(len(self.peer.arrivals) == calls, "Recommendations requested a model")
            edit("web", item=first["id"], enabled=False)
            edit("reset")
        require(self.peer.searches == [({"query": "street photography"}, None, None)] * 4,
                "Unexpected external disclosure or duplicate request")
        print("PASS  two chats, topic consent, isolated browser request and opposite rankings after restart")

        # User and assistant messages stay in the chat. The browser only
        # receives the narrowed search phrase after explicit Scout consent.
        edit("enable")
        car = "Думаю купить Toyota Camry"
        constraints = "В Москве до 2,5 млн от 2018 года"
        query = "toyota camry в москве до 2,5 млн от 2018 года"
        searches = len(self.peer.searches)
        chat("cars", car)
        watch, = profile()["items"]
        require(watch["query"] == "toyota camry" and not watch["web"] and not watch["scout"],
                "Unexpected initial purchase query or permission")
        chat("cars", constraints)
        refined, = profile()["items"]
        require(refined["id"] == watch["id"] and refined["query"] == query,
                "Follow-up constraints did not narrow a single watch")
        require(refined["firstSource"] == car and refined["source"] == constraints
                and refined["firstChat"] == refined["chat"] == "cars", "Missing purchase provenance")
        require(len(self.peer.searches) == searches, "Sent the purchase to a browser before approval")
        messages = self.api("messages", id="cars")
        calls = len(self.peer.arrivals)
        reads = len(self.peer.reads)
        edit("scout", enabled=True, hour=0, zone="UTC")
        self.kill()
        self.launch()
        digest = result()
        require(self.peer.searches[searches:] == [({"query": query, "mode": "scout"}, None, None)],
                "Scout sent extra fields, credentials, the original query or duplicate requests")
        require(len(self.peer.reads) == reads, "The car search also fetched unrelated headlines")
        require(len(self.peer.arrivals) == calls and messages == self.api("messages", id="cars"),
                "Scout called a model or wrote to the source chat")
        require(digest["id"] == refined["id"] and digest["web"] and digest["scout"] and digest["bundle"]
                and not digest["seen"] and digest["nextRun"] == 0, "Incorrect Scout delivery state")
        require(query in digest["reason"] and "Drom" in digest["reason"], "Missing listing explanation")
        rows = [digest, *digest["alternatives"]]
        expected = car_listings()
        require(len(rows) == 3, "Expected a primary listing and two alternatives")
        for actual, listing in zip(rows, (expected[2], expected[4], expected[5])):
            require(all(actual[k] == listing[k] for k in ("site", "url", "title", "excerpt")),
                    "Out-of-budget, old, duplicate or unverified listing made the digest")
        require(watch["id"] not in json.dumps(self.api("state")), "Published a private car digest")
        box = inbox()
        card, = box["messages"]
        require(card["item"] == digest["id"] and card["alternatives"] == digest["alternatives"]
                and not card["seen"] and not box["passive"], "Missing or pre-read private delivery")
        enabled = inbox("passive", revision=box["revision"], enabled=True)
        shown = inbox("expose", id=card["id"])
        require(shown["passive"] and shown["messages"][0]["seen"]
                and not shown["messages"][0]["ignored"], "Treated immediate exposure as a skip")
        reply = dict(action="reply", input="почему?", id=card["id"], revision=shown["revision"], nonce=str(uuid4()))
        rejected("inbox", **reply, expected=owner, answer="forged", vote=1)
        rejected("inbox", **reply, expected=owner, codex=True)
        rejected("inbox", **dict(reply, revision=box["revision"]), expected=owner)
        answered = inbox(**reply)
        turns = answered["messages"][0]["replies"]
        require(len(turns) == 1 and constraints in turns[0]["answer"] and car in turns[0]["answer"]
                and "nonce" not in turns[0], "Did not explain the two source messages")
        require(len(self.peer.arrivals) == calls and messages == self.api("messages", id="cars"),
                "Private question reached the shared chat or another model")
        edit("vote", item=digest["id"], url=digest["url"], useful=True)
        self.kill()
        self.launch()
        archived, = inbox()["messages"]
        require(archived["vote"] == 1 and archived["replies"] == turns, "Lost chat after rating and restart")
        rated, = profile()["items"]
        require(rated["rated"] == 1 and rated["lastVote"] == 1 and rated["status"] == "watching"
                and not rated["alternatives"] and not rated["bundle"] and rated["nextRun"] > rated["created"],
                "A rating lost the watch or left a stale digest")
        edit("scout", enabled=False, hour=0, zone="UTC")
        stopped, = profile()["items"]
        require(not stopped["web"] and not stopped["scout"] and stopped["nextRun"] == 0,
                "Stopping Scout granted a separate web permission")
        edit("reset")
        require(not inbox()["messages"] and not inbox()["passive"], "Reset left private activity")
        print("PASS  purchase follow-up, private Scout restart, three bounded Drom listings and rating")

        edit("enable")
        edit("scout", enabled=True, hour=0, zone="UTC")
        chat("ideas", "Что думаешь про Toyota Camry?")
        chat("elsewhere", constraints)
        hint, = profile()["items"]
        require(hint["query"] == "toyota camry" and hint["status"] == "noticed" and not hint["web"],
                "A different chat supplied the budget or a question started a search")
        named = "По Camry бюджет до 2,5 млн в Москве"
        chat("budget", named)
        linked, = profile()["items"]
        require(linked["query"] == "toyota camry до 2,5 млн в москве" and linked["firstChat"] == "ideas"
                and linked["chat"] == "budget" and linked["source"] == named,
                "A named cross-chat budget did not retain both source messages")
        self.kill()
        self.launch()
        result()
        current = inbox()
        delivery, = current["messages"]
        require(delivery["firstChat"] == "ideas" and delivery["chat"] == "budget", "Lost linked conversations")
        revised = inbox("reply", revision=current["revision"], id=delivery["id"],
                        input="дороговато, давай до двух", nonce=str(uuid4()))
        require(profile()["items"][0]["query"] == "toyota camry до 2000000 в москве"
                and revised["messages"][0]["query"] == linked["query"], "Budget reply lost city or rewrote history")
        print("PASS  private delivery, delayed feedback, provenance, restart and cross-chat price adjustment")
        edit("reset")
        edit("enable")
        chat("model1", "Что скажешь про Toyota Camry?")
        chat("model2", "Что скажешь про Toyota Corolla?")
        chat("unknown", "По Toyota до 2 млн")
        chat("contact", "По Camry до 2 млн и телефон 89001234567")
        hints = profile()["items"]
        require(sorted(item["query"] for item in hints) == ["toyota camry", "toyota corolla"]
                and all(item["status"] == "noticed" for item in hints),
                "Ambiguous or sensitive cross-chat evidence started a search")
        edit("reset")
        edit("enable")
        edit("scout", enabled=True, hour=0, zone="UTC")
        chat("weak", "Что думаешь про Toyota Camry?")
        searches = len(self.peer.searches)
        chat("stars", "I love astronomy.")
        self.kill()
        self.launch()
        story = result()
        require(story["url"] == "https://www.nasa.gov/astronomy/" and story["title"] == "Astronomy"
                and not story["alternatives"], "Failed to verify a public page")
        require(self.peer.searches[searches:] == [({"query": "astronomy", "mode": "scout"}, None, None)],
                "Sent a clue or extra account data to the browser")
        edit("reset")
        print("PASS  automatic discovery for a future interest, same-chat isolation and topic checks")


if __name__ == "__main__":
    main(Radar, Feed)

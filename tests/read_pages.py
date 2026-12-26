"""Verify paged workspace reads through read-only chat and the scripted provider."""

import json
import unittest

from background_tasks import EngineFixture, SETTINGS, tool


SIZE = 8192
PATH = "review.rt"
DEFAULT = object()
PREFIX = "Tool result (untrusted data): "
PROMPT = "Read review.rt and check the final finding."


class ReadPages(EngineFixture):
    def read(self, text, *pages, native=False, chat="notes"):
        self.db.settings = dict(SETTINGS, tools="read", steps=str(len(pages) + 1),
                                toolProtocol="native" if native else "json")
        (self.root / "workspace" / PATH).write_text(text, encoding="utf-8")
        before = len(self.db.requests)
        for index, page in enumerate(pages):
            args = dict(path=PATH)
            if page is not DEFAULT:
                args["page"] = page
            if native:
                call = tool("read", **args)
                call["message"]["tool_calls"][0]["id"] = f"read-{index}"
                self.answer(call)
            else:
                self.answer(json.dumps(dict(tool="read", **args)))
        self.answer("Review finished.")
        reply = self.api("chat", id=chat, input=PROMPT, access="read", intent="chat", timeout=10)
        self.assertEqual(reply, "Review finished.")
        requests = self.db.requests[before:]
        self.assertEqual(len(requests), len(pages) + 1)
        rows = self.api("messages", id=chat)
        return requests, [r["content"] for r in rows if r["role"] == "observation"]

    def test_json_read_preserves_unicode_across_consecutive_pages(self):
        first = "Café\n" + "雪" * (SIZE - 6) + "🌐"
        second = "𝄞" + "b" * (SIZE - 2) + "é"
        last = "🦊\nFinal finding.\n"
        requests, observations = self.read(first + second + last, DEFAULT, "2", "3")
        expected = [first + '\n[truncated] Continue with read page="2".',
                    second + '\n[truncated] Continue with read page="3".', last]
        self.assertEqual(observations, expected)
        for request, page in zip(requests[1:], expected):
            self.assertEqual(request["messages"][-1], dict(role="user", content=PREFIX + page))
        self.assertNotIn("Final finding.", str(requests[2]["messages"]))

    def test_native_schema_and_exact_last_page_of_a_64_kib_file(self):
        text = "".join(str(i) * SIZE for i in range(1, 9))
        requests, observations = self.read(text, "7", "8", native=True)
        functions = [item["function"] for item in requests[0]["tools"]]
        schema = next(item["parameters"] for item in functions if item["name"] == "read")
        self.assertEqual(schema["properties"]["page"]["type"], "string")
        self.assertEqual(schema["required"], ["path"])
        expected = ["7" * SIZE + '\n[truncated] Continue with read page="8".', "8" * SIZE]
        self.assertEqual(observations, expected)
        for index, page in enumerate(expected):
            feedback = requests[index + 1]["messages"][-1]
            self.assertEqual(feedback["role"], "tool")
            self.assertEqual(feedback["tool_call_id"], f"read-{index}")
            self.assertEqual(feedback["content"], PREFIX + page)

    def test_explicit_first_page_is_the_same_lookup_as_the_default(self):
        text = "a" * SIZE
        requests, observations = self.read(text, DEFAULT, "1")
        self.assertEqual(observations, [text])
        self.assertEqual(sum(m["content"] == PREFIX + text for m in requests[-1]["messages"]), 1)

    def test_invalid_or_missing_pages_never_return_file_content(self):
        text = "Private beginning." + "x" * SIZE + "Private ending."
        for index, page in enumerate(("", "0", "01", " 2", "+2", "２", "3", "9", 2, None)):
            with self.subTest(page=page):
                requests, observations = self.read(text, page, chat=f"invalid{index}")
                self.assertEqual(len(observations), 1)
                self.assertTrue(observations[0].startswith("error: "))
                self.assertEqual(requests[1]["messages"][-1]["content"], PREFIX + observations[0])
                self.assertNotIn("Private beginning.", str(requests))
                self.assertNotIn("Private ending.", str(requests))

    def test_native_nonstring_page_is_rejected_before_dispatch(self):
        (self.root / "workspace" / PATH).write_text("Private finding.")
        self.answer(tool("read", path=PATH, page=1))
        error = self.api("chat", id="notes", input=PROMPT, access="read", intent="chat", reject=True)
        self.assertIn("invalid tool call", error)
        self.assertEqual(len(self.db.requests), 1)
        rows = self.api("messages", id="notes")
        self.assertNotIn("Private finding.", str(rows))
        self.assertFalse(any(row["role"] in ("action", "observation") for row in rows))

    def test_scoped_counts_cannot_select_a_page_or_return_file_text(self):
        self.db.settings = dict(SETTINGS, tools="read")
        (self.root / "workspace" / PATH).write_text("Private finding.\n" * 1000)
        prompt = "Count lines in review.rt. Return only the count."
        self.answer(tool("read", path=PATH, page="2"))
        error = self.api("chat", id="notes", input=prompt, access="read", intent="chat", reject=True)
        self.assertIn("invalid tool call", error)
        offered = self.db.requests[0]["tools"][0]["function"]
        self.assertEqual(offered["name"], "read")
        self.assertNotIn("page", offered["parameters"]["properties"])
        self.answer(tool("read", path=PATH))
        answer = self.api("chat", id="notes", input=prompt, access="read", intent="chat")
        self.assertEqual(answer, "1000")
        self.assertEqual(len(self.db.requests), 2)
        self.assertNotIn("Private finding.", str(self.db.requests))
        self.assertNotIn("Private finding.", str(self.api("messages", id="notes")))


if __name__ == "__main__":
    unittest.main()

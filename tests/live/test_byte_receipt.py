"""Only publish the native byte record when it agrees with the synthetic input."""

import json
import unittest

from evidence import byte_receipt


class ByteReceipt(unittest.TestCase):
    def setUp(self):
        self.name = "payload.md"
        self.data = {self.name: "a"}
        self.event = {"path": self.name, "unit": "bytes", "bytes": 1, "count": 1}
        self.messages = [
            {"role": "user"},
            {"role": "action", "content": json.dumps({"tool": "read", "path": self.name})},
            {"role": "observation", "content": "1"},
            {"role": "count_receipt", "content": json.dumps(self.event)},
            {"role": "assistant", "content": "1"},
        ]

    def test_exact_value_and_record_order(self):
        m = self.messages
        self.assertEqual(byte_receipt(self.data, m, "1"), self.event)
        for log in (m[:-1], m + m, m[:3] + m[4:], m[:2] + [m[3], m[2], m[4]]):
            self.assertIsNone(byte_receipt(self.data, log, "1"))
        self.assertIsNone(byte_receipt(self.data, m, "1\n"))
        self.assertIsNone(byte_receipt({self.name: "é"}, m, "1"))
        self.assertIsNone(byte_receipt({"other.md": "a"}, m, "1"))

    def test_wrong_unit_action_number_and_duplicate_fields(self):
        for index, value in [
            (1, '{"tool":"write","path":"payload.md"}'),
            (1, '{"tool":"read","path":"other"}'),
            (2, "01"),
            (3, json.dumps(dict(self.event, unit="words"))),
            (3, json.dumps(dict(self.event, count=True))),
            (3, json.dumps(dict(self.event, bytes=1.0))),
            (3, '{"bytes": 2,' + json.dumps(self.event)[1:]),
            (3, "not json"),
            (4, "0"),
        ]:
            with self.subTest(index=index, value=value):
                log = self.messages.copy()
                log[index] = dict(log[index], content=value)
                self.assertIsNone(byte_receipt(self.data, log, "1"))

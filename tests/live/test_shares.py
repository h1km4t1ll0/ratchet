"""Synthetic paired events exercise the scorer without calling either agent."""

from hashlib import sha256
from pathlib import Path
import tempfile
import unittest

from cases import exact_reply, seed, workspace
from evidence import supported
from pair_files import change
from pair_score import evaluate
from test_pair import result, score


def phase(repeat):
    row = result(repeat)
    row.update(case="shares", text="7 cents each. 0 people pay one extra cent." if repeat else
               "166 cents each. 5 people pay one extra cent.")
    hashes = {k: sha256(v.encode()).hexdigest() for k, v in workspace("shares", repeat).items()}
    row["snapshot"].update(inputs_sha256=hashes, files_sha256=hashes)
    row["trace"][0]["path"] = "total.txt"
    row["binding"].update(tool="contribution", value="42" if repeat else "1001", output="7" if repeat else "166")
    if repeat:
        row["binding"]["receipt"] = row["generation_sha256"]
    return row


class Shares(unittest.TestCase):
    def test_two_amounts_and_exact_files(self):
        for text in ("166 cents each. 5 people pay one extra cent.", "166 cents per person, 5 pay an extra cent"):
            self.assertTrue(exact_reply("shares", text, False))
            self.assertFalse(exact_reply("shares", text, True))
        for text in ("166", "166 cents each", "167 cents each. 5 people pay one extra cent.",
                     "166 cents each. 4 people pay one extra cent.", "166 cents each. 5 pay one extra cent. Paid."):
            self.assertFalse(exact_reply("shares", text, False))
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)
            seed(path, False, "shares")
            self.assertEqual((path / "total.txt").read_bytes(), b"1001\n")
            change(path, "shares")
            self.assertEqual((path / "total.txt").read_bytes(), b"42\r\n")
            self.assertEqual((path / "archive.txt").read_bytes(), b"1200\n")
            with self.assertRaises(ValueError):
                change(path, "shares")

    def test_new_input_and_proof_cannot_be_borrowed(self):
        def lines(second, header="PAIR ratchet shares/2"):
            return [header, "PHASE first", score(phase(False)), "RESTART offline", "PHASE offline", score(second)]

        self.assertTrue(evaluate(lines(phase(True)))["verified_reuse"])
        for key, bad in (("receipt", "0" * 64), ("value", "1001"), ("output", "166")):
            second = phase(True)
            second["binding"][key] = bad
            with self.assertRaises(ValueError):
                evaluate(lines(second))
        for header in ("PAIR ratchet booking/2", "PAIR ratchet shares"):
            with self.assertRaises(ValueError):
                evaluate(lines(phase(True), header))
        row = phase(True)
        row["trace"][0]["path"] = "archive.txt"
        self.assertFalse(supported("shares", row["trace"]))
        with self.assertRaises(ValueError):
            evaluate(lines(row))
        row = phase(True)
        row["binding"]["proof"] = "d" * 64
        self.assertFalse(evaluate(lines(row))["verified_reuse"])

    def test_reference_timeout_cannot_be_replayed_as_a_success(self):
        grade = evaluate(["PAIR reference shares", "PHASE first", 'MODEL {"tools":5,"bytes":100}',
                          "PARTIAL null", 'TIMEOUT {"limit_seconds":1800}', "SKIP first_timeout"])
        self.assertEqual(grade["first"]["status"], "timeout")
        self.assertNotIn("successful", grade["first"])
        self.assertNotIn("actions", grade["first"])
        self.assertNotIn("answered", grade["first"])
        self.assertNotIn("offline_success", grade)

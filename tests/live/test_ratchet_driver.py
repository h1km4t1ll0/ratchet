"""Exercise the live client's reporting boundary without starting a model."""

from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from regress import compare


class Driver(unittest.TestCase):
    def invoke(self, phase, failure):
        script = Path(__file__).with_name("ratchet.py")
        responses = []
        for op, data in [("me", {"setup": True}), ("bootstrap", {}), ("config", {}), ("chat", "finished")]:
            if op == phase:
                break
            response = Mock()
            response.getheader.return_value = "sid=test"
            response.read.return_value = json.dumps({"data": data}).encode()
            responses.append(response)
        with (
            tempfile.TemporaryDirectory() as root,
            patch("http.client.HTTPConnection") as client,
            patch.dict(os.environ, RATCHET_WORK=root, BENCH_PORT="7000"),
            patch.object(sys, "argv", [str(script), "dispatch", "--changed"]),
        ):
            client.return_value.getresponse.side_effect = [*responses, failure]
            try:
                runpy.run_path(str(script))
            finally:
                client.assert_called_with("127.0.0.1", 7000, timeout=600)
                self.assertEqual(client.return_value.close.call_count, len(responses) + 1)

    def test_timeout_keeps_variant_and_phase_without_awarding_a_score(self):
        for phase in ("chat", "messages"):
            with self.subTest(phase=phase), redirect_stdout(io.StringIO()) as output:
                with self.assertRaises(SystemExit) as stopped:
                    self.invoke(phase, TimeoutError("PRIVATE"))
                self.assertEqual(stopped.exception.code, 0)
                line, = output.getvalue().splitlines()
                self.assertEqual(line.split()[0], "TIMEOUT")
                self.assertEqual(json.loads(line.split(" ", 1)[1]), {
                    "case": "dispatch", "changed": True, "limit_seconds": 600, "op": phase,
                })
                key = "dispatch", True
                self.assertEqual(compare(["BEGIN ratchet dispatch --changed", line], {key: {}}),
                                 [(key, "timeout")])

    def test_setup_timeout_remains_fatal(self):
        for phase in ("me", "bootstrap", "config"):
            with self.subTest(phase=phase), redirect_stdout(io.StringIO()) as output:
                with self.assertRaises(TimeoutError):
                    self.invoke(phase, TimeoutError())
                self.assertEqual(output.getvalue(), "")

    def test_unrelated_connection_failure_remains_fatal(self):
        with redirect_stdout(io.StringIO()) as output, self.assertRaises(ConnectionResetError):
            self.invoke("chat", ConnectionResetError())
        self.assertEqual(output.getvalue(), "")

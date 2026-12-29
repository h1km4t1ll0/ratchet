"""Exercise the shared benchmark deadline without starting either agent."""

import json
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().with_name("matched.sh")
DRIVERS = {"ratchet": "/suite/ratchet.py", "reference": "/suite/reference_agent.py"}
VARIANTS = ("", "--changed")
SCORE = 'SCORE {"case":"dispatch","ok":true}'
PARTIAL = 'PARTIAL {"trace":null,"trace_ok":false}'

# Print a result even on failure. A driver could hang or crash after scoring.
TIMEOUT = r"""#!/bin/sh
printf '%s\n' "$#" "$@" >> calls
if test "$6" = /suite/after_timeout.py; then
    printf '%s\n' "$DIAGNOSTIC"
    exit "$DIAGNOSTIC_EXIT"
fi
printf '%s\n' "$RESULT"
exit "$DRIVER_EXIT"
"""


class MatchedDeadline(unittest.TestCase):
    def invoke(self, *args, status=0, diagnostic=0):
        with tempfile.TemporaryDirectory() as work:
            timeout = Path(work) / "timeout"
            timeout.write_text(TIMEOUT)
            timeout.chmod(0o700)
            # Only the stub is on PATH. No driver, provider or container can run.
            env = dict(PATH=work, LC_ALL="C", RESULT=SCORE, DIAGNOSTIC=PARTIAL,
                       DRIVER_EXIT=str(status), DIAGNOSTIC_EXIT=str(diagnostic))
            result = subprocess.run(["/bin/sh", str(SCRIPT), *args], cwd=work, env=env,
                                    capture_output=True, text=True, timeout=5)
            calls = Path(work) / "calls"
            trace = calls.read_text().splitlines() if calls.exists() else []
            return result, trace

    def driver(self, agent, variant, **options):
        result, trace = self.invoke(agent, "dispatch", variant, **options)
        expected = ["8", "-k", "5", "600", "python", "-Bu", DRIVERS[agent], "dispatch", variant]
        if agent == "reference" and options.get("status") == 124:
            expected += ["8", "-k", "2", "10", "python", "-B", "/suite/after_timeout.py", "dispatch", variant]
        self.assertEqual(trace, expected)
        self.assertEqual(result.stderr, "")
        return result

    def test_only_a_successful_driver_releases_its_score(self):
        for agent in DRIVERS:
            for variant in VARIANTS:
                for status in (0, 1, 137):
                    with self.subTest(agent=agent, variant=variant, status=status):
                        result = self.driver(agent, variant, status=status)
                        self.assertEqual(result.returncode, status)
                        self.assertEqual(result.stdout, SCORE + "\n" if status == 0 else "")

    def test_timeout_records_the_variant_and_only_reference_collects_partial_evidence(self):
        for agent in DRIVERS:
            for variant in VARIANTS:
                with self.subTest(agent=agent, variant=variant):
                    result = self.driver(agent, variant, status=124)
                    self.assertEqual(result.returncode, 0)
                    *partial, outcome = result.stdout.splitlines()
                    self.assertEqual(partial, [PARTIAL] if agent == "reference" else [])
                    kind, body = outcome.split(" ", 1)
                    self.assertEqual(kind, "TIMEOUT")
                    self.assertEqual(json.loads(body), {"case": "dispatch", "changed": bool(variant),
                                                       "limit_seconds": 600})
                    self.assertNotIn("SCORE", result.stdout)

    def test_failed_or_expired_diagnostic_keeps_only_the_timeout_and_null_partial(self):
        for diagnostic in (1, 124):
            with self.subTest(diagnostic=diagnostic):
                result = self.driver("reference", "--changed", status=124, diagnostic=diagnostic)
                self.assertEqual(result.returncode, 0)
                self.assertEqual(result.stdout.splitlines(), [
                    "PARTIAL null", 'TIMEOUT {"case":"dispatch","changed":true,"limit_seconds":600}',
                ])

    def test_malformed_invocations_never_reach_timeout(self):
        for args in ((), ("unknown", "dispatch", ""), ("ratchet",), ("reference", "dispatch"),
                     ("ratchet", "", ""), ("ratchet", "Dispatch", ""), ("reference", "../dispatch", ""),
                     ("ratchet", 'dispatch"\nSCORE', ""), ("reference", "dispatch", "changed"),
                     ("ratchet", "dispatch", "--changed", "extra")):
            with self.subTest(args=args):
                result, trace = self.invoke(*args)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual((trace, result.stdout), ([], ""))


if __name__ == "__main__":
    unittest.main()

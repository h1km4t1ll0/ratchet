"""Private profile sharing never falls back to a workspace-wide grant."""

from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
from browser_control import BrowserControl


LOCAL = {"grant": "", "until": 0}
CODE = "0123456789abcdef"
USER = "tester_4"


class PrivateReview(unittest.TestCase):
    def setUp(self):
        wall = patch("time.time_ns", return_value=1_000_000_000)
        ticks = patch("browser_control.monotonic", return_value=10)
        self.wall, self.ticks = wall.start(), ticks.start()
        self.addCleanup(wall.stop)
        self.addCleanup(ticks.stop)
        self.output, self.signals = [], []
        self.request = Mock(return_value={"text": 'Snapshot s1 · scroll 0/0\nPage "Test"\nVisible text ""'})
        self.control = BrowserControl(self.request, True, self.output.append, signal=self.signals.append,
                                      profile="Demo · test · https://fixture.invalid")
        self.enter = self.control.terminal
        self.ping = self.control.profile_ping

    def review(self, user=USER):
        self.assertEqual(self.ping(True), LOCAL)
        self.enter("/share 2 " + user)
        self.assertTrue(self.control.private_review)
        self.assertTrue(self.control.paused)
        for part in (user, "+", "Computer", "refresh", "2 minutes", "/confirm share", "60 seconds",
                     "model", "history"):
            self.assertIn(part, self.output[-1])
        message = self.ping(True)
        self.assertRegex(message["challenge"], r"^[0-9a-f]{24}$")
        deadline = self.wall.return_value // 1_000_000 + 60_000
        self.assertEqual(message, {**LOCAL, "pair": user, "challenge": message["challenge"],
                                   "reviewUntil": deadline})
        self.assertEqual(self.ping(True), message)
        return message["challenge"]

    def test_only_the_broker_receives_the_pairing_material(self):
        challenge = self.review()
        self.wall.return_value += 20_000_000_000
        self.enter("/confirm share " + CODE)
        self.assertFalse(self.control.private_review)
        self.assertFalse(self.control.paused)
        grant = self.control.grant
        self.assertNotEqual(grant, challenge)
        self.assertEqual(self.ping(True), {"grant": grant, "until": 141000, "owner": USER,
                                          "challenge": challenge, "pin": CODE})
        self.assertEqual(self.signals, [{"profile": "grant", "grant": grant, "started": 21000, "until": 141000}])
        self.enter("/status")
        self.assertIn(USER, self.output[-1])
        self.assertIn("02:00", self.output[-1])
        self.assertIn("model", self.output[-1])
        self.assertIn("history", self.output[-1])
        self.wall.return_value += 100_000_000
        result = self.control.agent({"input": "inspect", "grant": grant, "id": "21001", "expires": 24001,
                                     "pin": CODE, "owner": USER, "challenge": challenge})
        self.request.assert_called_once_with({"input": "inspect", "snapshot": "", "grant": grant, "expires": 24001})
        self.control.interrupt("/takeover")
        self.assertEqual(self.ping(True), LOCAL)
        self.assertEqual(self.signals[-1], {"profile": "revoke", "grant": grant})
        for private in (CODE, challenge):
            self.assertNotIn(private, str((self.output, self.signals, self.request.call_args, result)))

    def test_capability_is_explicit_and_never_implicitly_widens_access(self):
        for support in (None, False, 1, "true", {}):
            self.assertEqual(self.ping(support), LOCAL)
            self.enter("/share 2 " + USER)
            self.assertFalse(self.control.private_review)
            self.enter("/confirm share")
            self.assertTrue(self.control.paused)
        self.review()
        self.assertEqual(self.ping(False), LOCAL)
        self.assertFalse(self.control.private_review)
        self.enter("/confirm share " + CODE)
        self.assertEqual(self.signals, [])
        self.review()
        self.enter("/confirm share " + CODE)
        grant = self.control.grant
        self.assertEqual(self.ping(False), LOCAL)
        self.assertTrue(self.control.paused)
        self.assertEqual(self.signals[-1], {"profile": "revoke", "grant": grant})
        self.assertEqual(self.ping(True), LOCAL)

    def test_partial_grant_is_never_publicly_advertised_on_downgrade(self):
        self.review()

        def downgrade(event):
            self.signals.append(event)
            if event["profile"] == "grant":
                self.assertEqual(self.ping(False), LOCAL)

        self.control.signal = downgrade
        self.enter("/confirm share " + CODE)
        self.assertTrue(self.control.paused)
        self.assertEqual([msg["profile"] for msg in self.signals], ["grant", "revoke"])
        self.assertEqual(self.ping(True), LOCAL)

    def test_failed_release_and_takeover_forget_every_pairing_field(self):
        self.review()
        self.control.signal = Mock(side_effect=BrokenPipeError())
        with self.assertRaises(BrokenPipeError):
            self.enter("/confirm share " + CODE)
        self.assertEqual(self.ping(True), LOCAL)
        self.control.signal = self.signals.append
        self.review()
        self.enter("/takeover")
        self.assertEqual(self.ping(True), LOCAL)
        self.enter("/confirm share " + CODE)
        self.assertEqual(self.signals, [])
        self.review()
        self.enter("/confirm share " + CODE)
        self.enter("/takeover")
        self.assertEqual(self.ping(True), LOCAL)
        self.enter("/share 1")
        self.enter("/confirm share")
        self.assertEqual(self.ping(True), {"grant": self.control.grant, "until": 61000})

    def test_private_status_during_review_explains_local_state_and_cancels(self):
        self.review()
        self.enter("/status")
        self.assertIn(USER, self.output[-1])
        self.assertIn("cancelled", self.output[-1])
        self.assertIn("Local control", self.output[-1])
        self.assertEqual(self.ping(True), LOCAL)

    def test_bad_username_or_malformed_confirmation_cancels_the_review(self):
        self.ping(True)
        for user in ("a", "ññ", "Upper", "a" * 41, "me you", "me\n", "/share", "alice@site", "user.1"):
            self.enter("/share 3 " + user)
            self.assertFalse(self.control.private_review)
            self.enter("/confirm share")
            self.assertTrue(self.control.paused)
        challenges = set()
        for command in ("/confirm share", "/confirm share " + CODE.upper(), "/confirm share " + CODE + " ",
                        "/confirm share " + CODE[:-1], "/confirm share " + CODE + "a",
                        "/confirm share " + CODE + "\n", "/cancel", "/status", "/confirm save-exit"):
            challenge = self.review()
            self.assertNotIn(challenge, challenges)
            challenges.add(challenge)
            self.assertIsNone(self.enter(command))
            self.assertFalse(self.control.private_review)
            self.enter("/confirm share " + CODE)
            self.assertTrue(self.control.paused)
            self.assertEqual(self.ping(True), LOCAL)
        self.assertEqual(self.signals, [])
        self.assertNotIn(CODE, str(self.output))

    def test_both_deadlines_and_clock_rollback_end_pairing(self):
        for clock, delta in ((self.wall, 60_000_000_000), (self.ticks, 60), (self.wall, -1), (self.ticks, -1)):
            self.review()
            clock.return_value += delta
            self.assertEqual(self.ping(True), LOCAL)
            self.assertFalse(self.control.private_review)
            self.enter("/confirm share " + CODE)
            self.assertTrue(self.control.paused)
        self.assertEqual(self.signals, [])
        self.review()
        self.enter("/confirm share " + CODE)
        self.ticks.return_value += 120
        self.assertEqual(self.ping(True), LOCAL)
        self.assertTrue(self.control.paused)
        self.assertEqual(self.signals[-1]["profile"], "revoke")

    def test_public_sharing_remains_explicit_and_contains_no_prior_identity(self):
        self.review("a-" * 20)
        self.enter("/cancel")
        self.enter("/share")
        self.assertFalse(self.control.private_review)
        self.assertEqual(self.ping(False), LOCAL)
        self.enter("/confirm share " + CODE)
        self.assertTrue(self.control.paused)
        self.enter("/share")
        self.enter("/confirm share")
        self.assertEqual(self.ping(False), {"grant": self.control.grant, "until": 301000})
        self.assertEqual(self.ping(True), self.ping(False))


if __name__ == "__main__":
    unittest.main()

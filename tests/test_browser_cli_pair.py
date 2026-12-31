"""Verify the private pairing handshake across the real foreground CLI."""

import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_browser_cli import APPROVED, ComputerHarness, GRANT, LOCAL, LOCAL_PAGE, PROFILE, writes


PING = {"ping": True, "private": 1}
LEGACY = {"ping": True}
USER = "fixture-admin"
CHALLENGE = "c" * 24
CODE = "0123456789abcdef"
REVIEW = "/share 2 " + USER
CONFIRM = "/confirm share " + CODE
OFFER = {**LOCAL, "pair": USER, "challenge": CHALLENGE, "reviewUntil": 61000}
ACTIVE = {"grant": GRANT, "until": 121000, "owner": USER, "challenge": CHALLENGE, "pin": CODE}
INSPECT = {"grant": GRANT, "input": "inspect", "id": "1201", "expires": 4201}


class PrivatePairCLI(ComputerHarness):
    def run_pair(self, *events, hello=PING, replies=(), status=None):
        output = self.invoke(*PROFILE, "--watch", events=[*events, KeyboardInterrupt()], replies=replies,
                             hello=hello, tokens=[CHALLENGE, GRANT], status=status)
        # The foreground broker alone needs the code and challenge. Neither
        # belongs in viewer updates, Chromium commands or process arguments.
        surfaces = (output, self.errors, self.view.mock_calls, self.launch.call_args_list,
                    self.install.call_args_list, writes(self.adapter))
        for marker in (CODE, CHALLENGE):
            self.assertNotIn(marker, str(surfaces))
        self.assertNotIn(USER, str(writes(self.adapter)))
        return list(map(json.loads, writes(self.broker)))

    def test_selected_user_and_code_travel_only_in_profile_pings(self):
        replies = self.run_pair(REVIEW, PING, PING, CONFIRM, PING, 1201, INSPECT,
                                "/status", "/takeover", PING, replies=[{"text": APPROVED}, {"text": LOCAL_PAGE}])
        self.assertEqual(replies, [LOCAL, OFFER, OFFER, ACTIVE, {"text": APPROVED}, LOCAL])
        self.assertEqual(list(map(json.loads, writes(self.adapter)[1:])), [
            {"profile": "grant", "grant": GRANT, "started": 1000, "until": 121000},
            {"input": "inspect", "snapshot": "", "grant": GRANT, "expires": 4201},
            {"profile": "revoke", "grant": GRANT},
            {"input": "inspect", "snapshot": ""},
        ])

    def test_only_the_exact_capability_enables_a_named_review(self):
        for hello in (LEGACY, {**PING, "private": True}, {**PING, "private": "1"},
                      {**PING, "private": 1.0}, {**PING, "ping": 1}, {**PING, "extra": 0}):
            with self.subTest(hello=hello):
                self.assertEqual(self.run_pair(REVIEW, PING, CONFIRM, PING, hello=hello), [LOCAL] * 3)
                self.assertEqual(len(writes(self.adapter)), 1)

    def test_downgrade_cancels_pending_review_and_revokes_active_access(self):
        for downgrade in (LEGACY, {**PING, "private": True}):
            with self.subTest(downgrade=downgrade):
                self.assertEqual(self.run_pair(REVIEW, PING, downgrade, PING, CONFIRM, PING),
                                 [LOCAL, OFFER, LOCAL, LOCAL, LOCAL])
                self.assertEqual(len(writes(self.adapter)), 1)
                self.assertEqual(self.run_pair(REVIEW, PING, CONFIRM, PING, downgrade, PING, 1201, INSPECT),
                                 [LOCAL, OFFER, ACTIVE, LOCAL, LOCAL, {"text": "@handoff"}])
                self.assertEqual(json.loads(writes(self.adapter)[-1]), {"profile": "revoke", "grant": GRANT})
                self.assertEqual(len(writes(self.adapter)), 3)

    def test_incomplete_or_expired_confirmation_never_becomes_a_public_grant(self):
        for commands in (["/confirm share"], ["/confirm share " + CODE.upper()], [CONFIRM[:-1]],
                         [CONFIRM + " "], [61000, CONFIRM]):
            with self.subTest(commands=commands):
                self.assertEqual(self.run_pair(REVIEW, PING, *commands, PING), [LOCAL, OFFER, LOCAL])
                self.assertEqual(len(writes(self.adapter)), 1)

    def test_takeover_beats_a_partial_ping_and_expiry_clears_the_pairing(self):
        revoked = {"profile": "revoke", "grant": GRANT}
        self.assertEqual(self.run_pair(REVIEW, PING, CONFIRM, PING, ("/takeover", "broker"), PING),
                         [LOCAL, OFFER, LOCAL, LOCAL])
        self.assertEqual(json.loads(writes(self.adapter)[-1]), revoked)
        self.assertEqual(self.run_pair(REVIEW, PING, CONFIRM, PING, ACTIVE["until"], PING, INSPECT),
                         [LOCAL, OFFER, ACTIVE, LOCAL, {"text": "@handoff"}])
        self.assertEqual(json.loads(writes(self.adapter)[-1]), revoked)

    def test_ambiguous_ping_disconnects_without_a_second_release(self):
        duplicate = b'{"ping":true,"private":true,"private":1}'
        self.assertEqual(self.run_pair(REVIEW, PING, CONFIRM, PING, duplicate, status="disconnected"),
                         [LOCAL, OFFER, ACTIVE])
        self.assertEqual(json.loads(writes(self.adapter)[-1]), {"profile": "revoke", "grant": GRANT})

    def test_public_and_ephemeral_protocols_stay_compatible(self):
        public = {"grant": GRANT, "until": 61000}
        self.invoke(*PROFILE, hello=PING, events=["/share 1", "/confirm share", PING, LEGACY, KeyboardInterrupt()])
        self.assertEqual(list(map(json.loads, writes(self.broker))), [LOCAL, public, public])
        self.invoke("browser", hello=PING, events=[LEGACY])
        self.assertEqual(writes(self.broker), ["ok", "ok"])


if __name__ == "__main__":
    unittest.main()

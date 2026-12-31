"""A profile never grants access because it was saved or previously shared."""

from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/computer"))
from browser_control import BrowserControl
from browser_view import View

SNAPSHOT = 'Snapshot s{} · scroll 0/0\nPage "Ratchet"\nVisible text "Synthetic"'


class ProfileControl(unittest.TestCase):
    profile = "profile demo · tenant workshop · https://example.org"

    def setUp(self):
        wall = patch("time.time_ns", return_value=1_000_000_000)
        clock = patch("browser_control.monotonic", return_value=10)
        self.wall = wall.start()
        self.clock = clock.start()
        self.addCleanup(wall.stop)
        self.addCleanup(clock.stop)
        self.request = Mock(return_value={"text": SNAPSHOT.format(5)})
        self.output = []
        self.local = []
        self.signals = []
        self.control = BrowserControl(self.request, True, self.output.append,
                                      profile=self.profile, on_control=self.local.append, signal=self.signals.append)
        self.enter = self.control.terminal

    def send(self, command, issued=1001, **fields):
        message = {"input": command, "id": str(issued), "expires": issued + 3000,
                   "grant": self.control.grant}
        return self.control.agent({**message, **fields})["text"]

    def test_preview_counts_down_independently_and_cannot_extend_access(self):
        # No listening port or browser. The observer derives the remaining
        # duration from the original deadline, even when frames stop arriving.
        with patch("browser_view.ThreadingHTTPServer"), patch("browser_view.Thread"), \
                patch("time.monotonic_ns", return_value=0) as ticks:
            viewer = View(interactive=True)
            self.share()
            viewer.set_local(False, self.control.until)
            self.assertEqual(viewer._control_status(), ("shared", 299900))
            ticks.return_value = 22_000_000_000
            self.assertEqual(viewer._control_status(), ("shared", 277900))
            self.wall.return_value -= 1_000_000
            self.assertEqual(viewer._control_status(), ("expired", None))
            self.assertEqual(viewer._control_status(), ("expired", None))
            viewer.set_local(True)
            self.assertEqual(viewer._control_status(), ("local", None))
            viewer.set_local(False, self.control.until + 50000)
            self.assertEqual(viewer._control_status(), ("expired", None))

    def share(self):
        self.enter("/share")
        for part in (self.profile, "tenant administrators", "model", "approved", "5 minutes", "/confirm share"):
            self.assertIn(part, self.output[-1])
        self.enter("/confirm share")
        self.assertFalse(self.control.paused)
        self.wall.return_value += 100_000_000

    def test_requires_foreground_and_excludes_checkpoints(self):
        for interactive, options in ((False, {}), (True, {"checkpoint": Mock()})):
            with self.assertRaises(ValueError):
                BrowserControl(self.request, interactive, self.output.append, profile=self.profile, **options)
        for label in ("", " ", "name\n/confirm share", {"profile": "sample"}):
            with self.assertRaises(ValueError):
                BrowserControl(self.request, True, self.output.append, profile=label)
        plain = BrowserControl(self.request, True, self.output.append)
        plain.terminal("/takeover")
        self.request.reset_mock()
        for line in ("/share", "/confirm share", "/save-exit", "/confirm save-exit"):
            self.assertIsNone(plain.terminal(line))
        self.assertTrue(plain.paused)
        self.request.assert_not_called()

    def test_release_requires_one_exact_current_confirmation(self):
        self.assertEqual(self.local, [True])
        self.assertEqual(self.send("inspect"), "@handoff")
        self.enter("/resume")
        self.assertIn("/share", self.output[-1])
        for line in ("/resume", "/cancel", "/help", "/confirm share ", "/confirm save-exit"):
            self.enter("/share")
            self.assertIsNone(self.enter(line))
            self.enter("/confirm share")
            self.assertTrue(self.control.paused)
        self.enter("/share")
        self.assertEqual(self.send("/confirm share"), "@handoff")
        self.clock.return_value += 60
        self.enter("/confirm share")
        self.assertTrue(self.control.paused)
        self.request.assert_not_called()

    def test_requires_new_inspection_and_fresh_non_replayed_actions(self):
        self.share()
        self.send("click @e1", snapshot="s4")
        self.send("inspect", 1000)
        self.send("observe", 1101)
        self.send("inspect", expires=4002)
        self.send("inspect", id=1001)
        self.request.assert_not_called()
        self.request.return_value = {"text": "Stale"}
        self.send("inspect")
        self.send("click @e1", 1002, snapshot="s4")
        self.request.assert_called_once()
        self.request.return_value = {"text": SNAPSHOT.format(5)}
        self.send("observe", 1003)
        self.request.reset_mock()
        self.send("click @e1", 1003, snapshot="s5")
        self.send("click @e1", 1004, snapshot="s4")
        self.send("click @e1", 1005, snapshot="s5", expires=True)
        self.send("click @e1", 1006)
        self.wall.return_value = 4_100_000_000
        self.send("click @e1", 1007, snapshot="s5")
        self.request.assert_not_called()
        self.send("click @e1", 4000, snapshot="s5")
        self.request.assert_called_once_with({"input": "click @e1", "snapshot": "s5",
                                              "grant": self.control.grant, "expires": 7000})

    def test_broker_cannot_speak_or_observe_host_protocol(self):
        self.share()
        self.control.agent(None)
        self.send("/confirm save-exit")
        self.send({"profile": "save-exit"})
        self.send("inspect", snapshot={"checkpoint": "capture"})
        self.request.assert_not_called()
        self.request.return_value = {"text": SNAPSHOT.format(8), "profile": "PRIVATE"}
        result = self.send("inspect", profile="save-exit", checkpoint="restore", url="PRIVATE")
        self.assertNotIn("PRIVATE", result)
        self.request.assert_called_once_with({"input": "inspect", "snapshot": "",
                                              "grant": self.control.grant, "expires": 4001})
        for serial, bad in enumerate((None, [], {"profile": "PRIVATE"}, {"text": {"profile": "PRIVATE"}}), 1002):
            self.request.return_value = bad
            self.assertNotIn("PRIVATE", str(self.send("inspect", serial)))

    def test_only_complete_canonical_snapshots_can_enable_actions(self):
        self.share()
        valid = SNAPSHOT.format(9).replace("Synthetic", "PRIVATE")
        row = '\n1 INPUT @e1 textbox "Note" [click, fill]'
        for issued, text in enumerate((
                "PRIVATE", "Snapshot s9 · PRIVATE", "Snapshot s9 · scroll 0/0",
                valid.replace("s9", "s0"), valid.replace("s9", "s09"), valid.replace("s9", "s" + "9" * 5000),
                valid.replace("0/0", "0/-1"), valid.replace("0/0", "0/0 extra"), valid.replace("Page", "Other"),
                valid + "\nSnapshot s10 · scroll 0/0", valid + "\x1b", valid + row + row,
                valid + row.replace("@e1", "@e2"), valid + "\n2 INPUT @e2 textbox",
                valid.replace("PRIVATE", "PRIVATE\ud800")), 1001):
            with self.subTest(issued=issued):
                self.request.return_value = {"text": text}
                self.assertEqual(self.send("inspect", issued), "Browser reply unavailable. Use inspect.")
                self.assertEqual(self.control.snapshot, "")
                self.assertTrue(self.control.refresh)
        accepted = valid.replace("0/0", "-2/24").replace("PRIVATE", "Пример 🌍") + row
        self.request.return_value = {"text": accepted}
        self.assertEqual(self.send("observe", 1080), accepted)
        self.assertEqual(self.control.snapshot, "s9")

    def test_snapshot_numbers_never_rewind_across_errors_or_ownership_changes(self):
        self.enter("inspect")
        self.share()
        for issued, number in enumerate((5, 6, 6, 4), 1001):
            self.request.return_value = {"text": SNAPSHOT.format(number)}
            self.assertEqual(self.send("inspect", issued).startswith("Snapshot "), issued == 1002)
        self.request.reset_mock()
        self.send("click @e1", 1005, snapshot="s6")
        self.request.assert_not_called()
        self.control.interrupt("/takeover")
        self.share()
        self.request.return_value = {"text": SNAPSHOT.format(6)}
        self.assertNotIn("Synthetic", self.send("inspect", 1101))

    def test_one_supported_command_per_profile_request(self):
        self.enter("/share 1")
        self.enter("inspect\n/confirm share")
        self.enter("/confirm share")
        self.assertTrue(self.control.paused)
        self.request.assert_not_called()
        self.share()
        self.send("inspect")
        self.request.reset_mock()
        for issued, command in enumerate(("inspect", "handoff", "click @e1 extra", "fill 01 abc", "press F12",
                                          "open http://example.org", "fill 1 x\n/confirm share", "fill 1 \u2028",
                                          "select 3 \udfff", "fill @e1 " + "й" * 1024, " /resume"), 1002):
            self.send(command, issued, snapshot="s5")
        self.request.assert_not_called()
        error = "Action unavailable. Inspect again and check the allowed site, action and element."
        self.request.return_value = {"text": error}
        self.assertEqual(self.send("fill @e1 А Б", 1090, snapshot="s5"), self.request.return_value["text"])
        self.request.assert_called_once()
        self.assertTrue(self.control.refresh)

    def test_takeover_and_handoff_revoke_until_new_review(self):
        self.share()
        self.send("inspect")
        self.enter("/takeover")
        self.assertEqual(self.send("inspect", 1004), "@handoff")
        self.enter("/resume")
        self.assertTrue(self.control.paused)
        self.share()
        self.request.reset_mock()
        self.send("inspect", 1099)
        self.send("click @e1", 1101, snapshot="s5")
        self.assertEqual(self.send("handoff", 1102), "@handoff")
        self.assertEqual(self.send("inspect", 1103), "@handoff")
        self.assertEqual(self.local, [True, False, True, False, True])
        self.request.assert_not_called()

    def test_ping_revokes_and_grant_cannot_be_extended_while_shared(self):
        self.share()
        self.clock.return_value += 299
        self.enter("/share")
        self.enter("/confirm share")
        self.control.tick()
        self.assertFalse(self.control.paused)
        self.clock.return_value += 1
        self.control.tick()
        self.control.tick()
        self.assertEqual(self.local, [True, False, True])
        self.assertEqual(self.send("inspect"), "@handoff")
        self.request.assert_not_called()

    def test_expiry_without_ping_and_during_request(self):
        self.share()
        self.wall.return_value += 300_000_000_000
        self.assertEqual(self.send("inspect", 301001), "@handoff")
        self.request.assert_not_called()
        self.share()

        def slow_request(_):
            self.clock.return_value += 300
            return {"text": "Snapshot s6 · PRIVATE"}

        self.request.side_effect = slow_request
        self.assertEqual(self.send("inspect", 301101), "@handoff")
        self.request.assert_called_once()
        self.assertTrue(self.control.paused)

    def test_save_exit_is_local_confirmed_one_shot(self):
        self.share()
        self.enter("/save-exit")
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.enter("/takeover")
        self.enter("/save-exit")
        self.assertIn(self.profile, self.output[-1])
        self.assertIn("/confirm save-exit", self.output[-1])
        self.enter("inspect")
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.enter("/save-exit")
        self.clock.return_value += 61
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.enter("/save-exit")
        self.assertEqual(self.enter("/confirm save-exit"), "save-exit")
        self.assertIsNone(self.enter("/confirm save-exit"))
        self.assertTrue(self.control.paused)

    def test_exact_review_duration_and_no_implicit_renewal(self):
        for minutes in ("0", "6", "05", "1.5", "+2", "1 ", " 1", "٣", "3\n", "3 minutes"):
            self.enter("/share " + minutes)
            self.enter("/confirm share")
            self.assertTrue(self.control.paused)
        self.assertEqual(self.signals, [])
        self.enter("/share 1")
        self.assertIn("1 minute", self.output[-1])
        self.enter("/confirm share")
        grant = self.control.grant
        self.assertRegex(grant, r"^[0-9a-f]{24}$")
        self.assertEqual(self.control.until, 61000)
        self.assertEqual(self.signals, [{"profile": "grant", "grant": grant, "started": 1000, "until": 61000}])
        self.assertIn("01:00", self.output[-1])
        self.enter("/share 5")
        self.enter("/confirm share")
        self.clock.return_value += 6
        self.enter("/status")
        self.assertIn("00:54", self.output[-1])
        self.wall.return_value += 59_900_000_000
        self.enter("/status")
        self.assertIn("00:01", self.output[-1])
        before = len(self.output)
        self.control.tick()
        self.assertEqual(len(self.output), before)
        self.wall.return_value += 100_000_000
        self.control.tick()
        self.control.tick()
        self.assertEqual(self.signals[1:], [{"profile": "revoke", "grant": grant}])
        self.assertIsNone(self.control.grant)
        self.assertIsNone(self.control.until)
        self.assertIn("expired", " ".join(self.output[before:]))
        self.enter("/status")
        self.assertIn("Local control", self.output[-1])
        self.assertNotIn(grant, " ".join(self.output))
        self.request.assert_not_called()

    def test_clock_rollback_invalidates_pending_and_active_review(self):
        for clock, delta in ((self.wall, 100_000_000), (self.clock, 1)):
            self.enter("/share 2")
            clock.return_value += delta
            self.control.tick()
            clock.return_value -= delta
            self.enter("/confirm share")
            self.assertTrue(self.control.paused)
            self.share()
            clock.return_value += delta
            self.control.tick()
            clock.return_value -= delta
            self.control.tick()
            self.assertTrue(self.control.paused)
            self.assertIsNone(self.control.grant)
        self.request.assert_not_called()

    def test_missing_or_failed_signal_keeps_control_local(self):
        for signal in (None, Mock(side_effect=BrokenPipeError()), Mock(return_value=False)):
            local = []
            control = BrowserControl(self.request, True, self.output.append, profile=self.profile,
                                     on_control=local.append, signal=signal)
            control.terminal("/share")
            if signal is None:
                control.terminal("/confirm share")
            else:
                with self.assertRaises(BrokenPipeError):
                    control.terminal("/confirm share")
            self.assertEqual(local, [True])
            self.assertTrue(control.paused)
            self.assertIsNone(control.grant)
            self.assertIsNone(control.until)
        self.request.assert_not_called()

    def test_adapter_notified_before_control_changes_even_on_revoke_failure(self):
        events = []

        def signal(message):
            events.append(message["profile"])
            if message["profile"] == "revoke":
                raise BrokenPipeError()

        control = BrowserControl(self.request, True, self.output.append, profile=self.profile,
                                 on_control=events.append, signal=signal)
        control.terminal("/share")
        control.terminal("/confirm share")
        grant = control.grant
        with self.assertRaises(BrokenPipeError):
            control.terminal("/takeover")
        self.assertEqual(events, [True, "grant", False, "revoke", True])
        self.assertTrue(control.paused)
        self.assertIsNone(control.grant)
        self.assertEqual(control.agent({"input": "inspect", "grant": grant, "id": "1001", "expires": 4001}),
                         {"text": "@handoff"})
        self.request.assert_not_called()

    def test_delayed_signal_never_publishes_expired_grant(self):
        def delayed_signal(message):
            self.signals.append(message)
            self.wall.return_value += 60_000_000_000

        control = BrowserControl(self.request, True, self.output.append, profile=self.profile,
                                 on_control=self.local.append, signal=delayed_signal)
        control.terminal("/share 1")
        control.terminal("/confirm share")
        self.assertTrue(control.paused)
        self.assertIsNone(control.grant)
        self.assertEqual([event["profile"] for event in self.signals], ["grant", "revoke"])
        self.assertNotIn(False, self.local)
        self.request.assert_not_called()

    def test_failed_control_notification_revokes_the_private_grant(self):
        def display_state(local):
            if not local:
                raise OSError("Preview unavailable")

        control = BrowserControl(self.request, True, self.output.append, profile=self.profile,
                                 on_control=display_state, signal=self.signals.append)
        control.terminal("/share")
        with self.assertRaises(OSError):
            control.terminal("/confirm share")
        self.assertTrue(control.paused)
        self.assertIsNone(control.grant)
        self.assertEqual(self.signals[-1], {"profile": "revoke", "grant": self.signals[0]["grant"]})
        self.request.assert_not_called()

    def test_restart_rejects_old_grant_even_with_same_release_time(self):
        self.share()
        grant = self.control.grant
        self.wall.return_value = 1_000_000_000
        control = BrowserControl(self.request, True, self.output.append, profile=self.profile,
                                 signal=self.signals.append)
        message = {"input": "inspect", "id": "1001", "expires": 4001, "grant": grant}
        self.assertEqual(control.agent(message), {"text": "@handoff"})
        control.terminal("/share 3")
        control.terminal("/confirm share")
        self.assertNotEqual(control.grant, grant)
        self.wall.return_value += 100_000_000
        self.assertEqual(control.agent(message), {"text": "@handoff"})
        self.request.assert_not_called()
        self.assertIn("Snapshot", control.agent({**message, "grant": control.grant})["text"])
        self.request.assert_called_once()

    def test_wall_deadline_and_status_each_cancel_a_confirmation(self):
        for action in ("share", "save-exit"):
            self.enter("/" + action)
            self.wall.return_value += 60_000_000_000
            self.assertIsNone(self.enter("/confirm " + action))
            self.enter("/" + action)
            self.enter("/status")
            self.assertIsNone(self.enter("/confirm " + action))
        self.assertEqual(self.signals, [])
        self.assertTrue(self.control.paused)

    def test_grant_bound_to_each_request_including_handoff_and_reshare(self):
        self.share()
        prior = self.control.grant
        self.enter("/takeover")
        self.request.assert_called_once_with({"input": "inspect", "snapshot": ""})
        self.request.reset_mock()
        self.enter("/share 2")
        self.enter("/confirm share")
        self.assertNotEqual(prior, self.control.grant)
        self.wall.return_value += 100_000_000
        for command in ("inspect", "observe", "handoff"):
            for grant in (prior, None, {}, 123):
                self.assertEqual(self.send(command, 1101, grant=grant), "@handoff")
            self.control.agent({"input": command, "id": "1101", "expires": 4101})
        for issued in (1100, 1201):
            self.send("handoff", issued)
        self.send("handoff", 1101, expires=4102)
        self.assertFalse(self.control.paused)
        self.request.assert_not_called()
        self.send("inspect", 1101)
        self.send("handoff", 1101)
        self.assertFalse(self.control.paused)
        self.assertEqual(self.send("handoff", 1102), "@handoff")
        self.assertTrue(self.control.paused)
        self.request.assert_called_once()

    def test_takeover_during_request_never_performs_nested_inspection(self):
        self.share()
        grant = self.control.grant

        def delayed(_):
            self.control.interrupt("/status")
            self.assertIn("05:00", self.output[-1])
            self.control.interrupt("/takeover")
            self.assertEqual(self.signals[-1], {"profile": "revoke", "grant": grant})
            for line in ("inspect", "/share", "/confirm share", "/save-exit", "/confirm save-exit"):
                self.control.interrupt(line)
            return {"text": "Snapshot s8 · PRIVATE"}

        self.request.side_effect = delayed
        self.assertEqual(self.send("observe"), "@handoff")
        self.request.assert_called_once()
        self.assertEqual(self.control.snapshot, "")
        self.assertTrue(self.control.paused)
        self.assertNotIn("PRIVATE", " ".join(self.output))

    def test_changed_grant_withholds_in_flight_result_even_after_reshare(self):
        self.share()
        original = self.control.grant

        def delayed(_):
            self.control.interrupt("/takeover")
            self.share()
            return {"text": "Snapshot s8 · PRIVATE"}

        self.request.side_effect = delayed
        self.assertEqual(self.send("inspect"), "@handoff")
        self.assertNotEqual(self.control.grant, original)
        self.assertEqual(self.control.snapshot, "")
        self.assertTrue(self.control.refresh)
        self.request.assert_called_once()

    def test_request_deadline_discards_late_snapshot_before_grant_expires(self):
        self.share()
        self.send("inspect")
        for issued, clock, delta in ((1002, self.wall, 2_902_000_000), (4003, self.clock, 3)):
            def late(_):
                clock.return_value += delta
                return {"text": SNAPSHOT.format(8)}

            self.request.side_effect = late
            self.assertEqual(self.send("inspect", issued), "@handoff")
            self.assertEqual(self.control.snapshot, "")
            self.assertTrue(self.control.refresh)
            self.assertFalse(self.control.paused)
            self.wall.return_value += 100_000_000
        self.request.assert_called_with({"input": "inspect", "snapshot": "", "grant": self.control.grant,
                                         "expires": 7003})
        self.request.side_effect = None
        self.request.return_value = {"text": SNAPSHOT.format(8)}
        self.assertNotIn("Synthetic", self.send("observe", 4004))


if __name__ == "__main__":
    unittest.main()

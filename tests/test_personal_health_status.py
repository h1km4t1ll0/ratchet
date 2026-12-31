"""A grant and a successful scan are not evidence of a live process."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from runtime.personal import sync, sync_api
from runtime.personal.client import Problem
from runtime.personal.connect_store import publish
from runtime.personal.sync_store import Store


CFG = sync_api.config(dict(port=3000, tenant="studio", username="tester", service="drive",
                           identifier="private-folder"))
SOURCE = "d" * 64
ACCOUNT = "a" * 64
PASSWORD = "fixture-local-password"
CONSENT, VERSION, REVISION = (str(uuid4()) for _ in range(3))
SEEN = 1800000000123
OK = dict(status="ok", seen=SEEN, next=SEEN + 300000)
BLOCKED = dict(status="blocked", seen=SEEN, next=0)


class HealthStatus(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        self.directory = self.home / ".ratchet-sync-work"
        self.directory.mkdir(mode=0o700)
        self.store = stack.enter_context(Store(self.directory))
        self.store.write("config.json", CFG)
        self.record = dict(config=CFG, account=ACCOUNT, source=SOURCE, consent=CONSENT, running=True)
        self.store.write("grant.json", self.record)
        self.state = dict(result="ok", failures=0, next=1800000300, consent=CONSENT)
        self.store.write("state.json", self.state)
        self.reply = dict(service="drive", source=SOURCE, consent=CONSENT, enabled=True,
                          version=VERSION, count=3, checked=SEEN)
        self.post = stack.enter_context(patch.object(sync_api.SyncAgenda, "_post", return_value=self.reply))
        self.login = stack.enter_context(patch.object(sync, "session"))
        self.login.return_value.__enter__.return_value = sync_api.SyncAgenda(3000, "studio", "tester")
        self.clock = stack.enter_context(patch("time.time", return_value=1800000001))

    def status(self, code=0):
        out, err = StringIO(), StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            result = sync.main(["status", str(self.directory)])
        self.assertEqual(err.getvalue(), "")
        self.assertEqual(result, code)
        for hidden in (CFG["identifier"], CFG["username"], ACCOUNT, PASSWORD, SOURCE, CONSENT,
                       VERSION, REVISION, "secret.invalid", str(self.directory)):
            self.assertNotIn(hidden, out.getvalue())
        return json.loads(out.getvalue())

    def test_old_server_and_no_reports_yet(self):
        for extension in ({}, dict(health=None, healthRevision=REVISION)):
            self.reply.update(extension)
            report = self.status()
            self.assertEqual((report["worker"], report["checked"], report["stored"]), ("unknown", SEEN, 3))
            self.assertNotIn("health", report)
            self.assertEqual(self.post.call_args.kwargs["action"], "sync-status")

    def test_local_seconds_and_server_milliseconds_survive_overdue_retry(self):
        for health in (OK, dict(OK, status="retry")):
            self.reply.update(health=health, healthRevision=REVISION, checked=SEEN if health == OK else SEEN - 5000)
            for now, worker in ((1800000000, "unknown"), (1800000001, "recent"),
                                (1800000300, "recent"), (1800000301, "overdue")):
                self.clock.return_value = now
                report = self.status()
                self.assertEqual((report["worker"], report["health"]), (worker, health))
                self.assertEqual((report["checked"], report["next"]), (self.reply["checked"], self.state["next"]))
                self.assertEqual(report["local"], "enabled")
                self.assertTrue(report["matches"])
        self.assertEqual(self.post.call_count, 8)

    def test_legacy_suspension_has_manual_guidance_without_health(self):
        self.reply.update(enabled=False)
        self.store.write("grant.json", dict(self.record, running=False))
        self.store.write("state.json", dict(self.state, result="suspended"))
        report = self.status()
        self.assertEqual(report["worker"], "off")
        self.assertNotIn("health", report)
        self.assertIn('sync enable "$store"', report["recovery"])

    def test_blocked_manual_grant_has_no_scheduled_scan(self):
        self.reply.update(enabled=False, health=BLOCKED, healthRevision=REVISION)
        self.store.write("grant.json", dict(self.record, running=False))
        self.store.write("state.json", dict(self.state, result="suspended"))
        report = self.status()
        self.assertEqual((report["worker"], report["local"], report["server"]), ("blocked", "off", "off"))
        self.assertEqual(report["health"], BLOCKED)
        self.assertIsNone(report["next"])
        self.assertIn('sync enable "$store"', report["recovery"])
        self.assertNotIn("reconnect", report["recovery"])
        self.assertFalse(self.store.read("grant.json")["running"])
        self.assertEqual(self.post.call_count, 1)

    def test_blocked_browser_grant_requires_reconnect(self):
        self.directory = self.home / ".ratchet-sync-other"
        with patch.object(Path, "home", return_value=self.home):
            publish(self.directory, CFG, {}, PASSWORD, ACCOUNT, SOURCE, "files")
        with Store(self.directory) as store:
            binding = store.read("connection.json")["binding"]
            store.write("grant.json", dict(self.record, binding=binding, running=False))
        self.reply.update(enabled=False, health=BLOCKED, healthRevision=REVISION)
        report = self.status()
        self.assertIn('sync reconnect "$store"', report["recovery"])
        self.assertNotIn(binding, json.dumps(report))
        self.assertEqual(self.post.call_count, 1)
        with Store(self.directory) as store:
            store.write("grant.json", dict(self.record, binding=binding))
        self.assertIn('sync stop "$store"', self.status()["recovery"])

    def test_stopped_and_replaced_grants(self):
        self.reply.update(enabled=False, health=None, healthRevision=REVISION)
        self.assertEqual(self.status()["worker"], "off")
        self.reply.update(consent=str(uuid4()), health=BLOCKED)
        report = self.status()
        self.assertFalse(report["matches"])
        self.assertEqual(report["worker"], "mismatch")
        self.assertFalse({"health", "checked", "stored", "recovery"} & report.keys())

    def test_unavailable_or_malformed_health_is_unconfirmed(self):
        self.reply.update(health=dict(OK, url="https://secret.invalid"), healthRevision=REVISION)
        for failure in (None, Problem("https://secret.invalid")):
            self.post.side_effect = failure
            report = self.status(code=1)
            self.assertEqual((report["worker"], report["server"]), ("unconfirmed", "unconfirmed"))
            self.assertNotIn("health", report)

    def test_suspended_browser_keeps_recovery_guidance_when_local_login_is_unavailable(self):
        self.directory = self.home / ".ratchet-sync-suspended"
        with patch.object(Path, "home", return_value=self.home):
            publish(self.directory, CFG, {}, PASSWORD, ACCOUNT, SOURCE, "files")
        with Store(self.directory) as store:
            binding = store.read("connection.json")["binding"]
            store.write("grant.json", dict(self.record, binding=binding, running=False))
            store.write("state.json", dict(self.state, result="suspended"))
        self.login.side_effect = Problem("https://secret.invalid")
        report = self.status(code=1)
        self.assertEqual((report["worker"], report["server"]), ("unconfirmed", "unconfirmed"))
        self.assertNotIn("health", report)
        self.assertIn('sync reconnect "$store"', report["recovery"])
        self.assertIn('sync enable "$store"', report["recovery"])
        self.post.assert_not_called()

    def test_local_change_during_request_discards_response(self):
        self.reply.update(health=OK, healthRevision=REVISION)
        for name, old, new in (("grant.json", self.record, dict(self.record, running=False)),
                               ("config.json", CFG, dict(CFG, tenant="other")),
                               ("state.json", self.state, dict(self.state, next=1800000600))):
            def replace(*args, **kwargs):
                self.store.write(name, new)
                return self.reply

            self.post.side_effect = replace
            report = self.status(code=1)
            self.assertEqual(report["worker"], "unconfirmed")
            self.assertFalse({"health", "checked", "stored", "next", "hint"} & report.keys())
            self.store.write(name, old)

    def test_swapped_directory_during_outage_discards_local_details(self):
        def replace_then_fail(*args, **kwargs):
            self.directory.rename(self.home / ".old")
            self.directory.mkdir(mode=0o700)
            raise Problem("https://secret.invalid")

        self.post.side_effect = replace_then_fail
        report = self.status(code=1)
        self.assertEqual(report, dict(worker="unconfirmed", local="unconfirmed", server="unconfirmed"))

    def test_destination_change_fails_before_login(self):
        self.store.write("config.json", dict(CFG, username="different"))
        self.assertEqual(self.status(code=1)["worker"], "unconfirmed")
        self.login.assert_not_called()
        self.post.assert_not_called()

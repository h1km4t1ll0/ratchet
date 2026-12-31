"""Offline agenda boundary for worker health, including legacy sync peers."""

import json
from unittest import TestCase
from unittest.mock import Mock, patch

from runtime.personal import sync_api
from runtime.personal.client import Problem, Revoked


OWNER = dict(tenant="studio", username="tester")
VERSION = "10000000-0000-4000-8000-000000000001"
CONSENT = "20000000-0000-4000-8000-000000000002"
REVISION = "30000000-0000-4000-8000-000000000003"
UPDATED = "40000000-0000-4000-8000-000000000004"
ROTATED = "50000000-0000-4000-8000-000000000005"
SEEN = 1800000000314
SOURCE = "a" * 64
MARKER = "https://example.invalid/private-marker"
LINK = dict(service="drive", source=SOURCE, consent=CONSENT, enabled=True,
            version=VERSION, count=0, checked=None)
REPORT = dict(version=VERSION, consent=CONSENT, healthRevision=REVISION, status="retry", delay=300)
APPLY = dict(version=VERSION, consent=CONSENT, events=[])
RETRY = dict(status="retry", seen=SEEN, next=SEEN + 300000)
BLOCKED = dict(status="blocked", seen=SEEN, next=0)
OK = dict(status="ok", seen=SEEN, next=SEEN + 300000)


class HealthAPI(TestCase):
    def setUp(self):
        self.api = sync_api.SyncAgenda(17341, **OWNER)
        self.api._post = Mock()

    def send(self, action, fields, reply):
        self.api._post.reset_mock()
        self.api._post.return_value = reply
        result = self.api.sync(action, SOURCE, "drive", **fields)
        self.api._post.assert_called_once_with("agenda", action="sync-" + action, expected=OWNER,
                                               source=SOURCE, service="drive", **fields)
        self.assertEqual(result, reply)

    def rejected(self, action, fields, reply, error=Problem):
        with self.assertRaises(error) as failure:
            self.send(action, fields, reply)
        self.api._post.assert_called_once()
        for value in (MARKER, SOURCE, CONSENT, REVISION, VERSION):
            self.assertNotIn(value, str(failure.exception))

    def test_legacy_and_missing_sources_have_no_capability(self):
        missing = dict(LINK, consent=None, enabled=False)
        self.send("status", {}, missing)
        self.send("status", {}, LINK)
        self.send("remove", dict(consent=CONSENT), missing)
        self.rejected("status", {}, dict(missing, health=None, healthRevision=REVISION))
        self.send("apply", APPLY, dict(LINK, version=UPDATED, checked=SEEN))
        self.send("apply", APPLY, dict(LINK, version=UPDATED, checked=SEEN, health=None, healthRevision=ROTATED))

    def test_agenda_http_wrapper_supplies_an_unrelated_pairing_flag(self):
        for paired in (True, False):
            legacy = dict(LINK, paired=paired)
            self.send("status", {}, legacy)
            current = dict(legacy, healthRevision=REVISION, health=None)
            self.send("status", {}, current)
            self.send("health", REPORT, dict(current, healthRevision=ROTATED, health=RETRY))
            self.send("apply", dict(APPLY, interval=300),
                      dict(current, version=UPDATED, checked=SEEN, healthRevision=ROTATED, health=OK))
        for bad in (None, MARKER, 1, {}, "true"):
            self.rejected("status", {}, dict(LINK, paired=bad))

    def test_opt_in_success_requires_atomic_scan_timestamp_and_interval(self):
        applied = dict(LINK, version=UPDATED, checked=SEEN, healthRevision=ROTATED, health=OK)
        for seconds in (300, 86400):
            self.send("apply", dict(APPLY, interval=seconds), dict(applied, health=dict(OK, next=SEEN + seconds * 1000)))
        self.rejected("apply", APPLY, applied)
        for bad in (dict(LINK, version=UPDATED, checked=SEEN), dict(applied, health=None),
                    dict(applied, checked=SEEN + 1), dict(applied, health=RETRY),
                    dict(applied, health=dict(OK, next=SEEN + 301000))):
            self.rejected("apply", dict(APPLY, interval=300), bad)

    def test_failure_reports_bind_original_grant_and_rotate_only_expected_versions(self):
        for seconds in (300, 86700):
            reply = dict(LINK, checked=SEEN - 100, healthRevision=ROTATED,
                         health=dict(RETRY, next=SEEN + seconds * 1000))
            self.send("health", dict(REPORT, delay=seconds), reply)
        self.send("health", dict(REPORT, status="blocked", delay=0),
                  dict(LINK, enabled=False, version=UPDATED, healthRevision=ROTATED, health=BLOCKED))

    def test_reject_mismatched_failure_or_stale_acknowledgement_without_replaying(self):
        reply = dict(LINK, healthRevision=ROTATED, health=RETRY)
        self.rejected("health", REPORT, dict(reply, consent=UPDATED), Revoked)
        for bad in (LINK, dict(reply, version=UPDATED), dict(reply, healthRevision=REVISION),
                    dict(reply, health=None), dict(reply, health=BLOCKED), dict(reply, enabled=False),
                    dict(reply, health=dict(RETRY, next=SEEN + 301000)),
                    dict(reply, service="github"), dict(reply, source="b" * 64)):
            self.rejected("health", REPORT, bad)
        self.rejected("health", dict(REPORT, status="blocked", delay=0), dict(reply, health=BLOCKED))

    @patch("http.client.HTTPConnection")
    def test_lost_report_uses_one_bound_request_and_never_leaks_the_error(self, connect):
        api = sync_api.SyncAgenda(17341, **OWNER)
        api._cookie = "ratchet_session=" + "a" * 64
        peer = connect.return_value
        peer.getresponse.side_effect = TimeoutError(MARKER)
        with self.assertRaises(Problem) as failure:
            api.sync("health", SOURCE, "drive", **REPORT)
        self.assertNotIn(MARKER, str(failure.exception))
        connect.assert_called_once_with("127.0.0.1", 17341, timeout=10)
        peer.request.assert_called_once()
        peer.close.assert_called_once()
        call = peer.request.call_args
        self.assertEqual(call.args, ("POST", "/api"))
        self.assertEqual(call.kwargs["headers"]["Cookie"], api._cookie)
        self.assertEqual(json.loads(call.kwargs["body"]), dict(REPORT, op="agenda", action="sync-health",
                                                              expected=OWNER, source=SOURCE, service="drive"))

    def test_only_exact_failure_fields_can_leave_the_process(self):
        for fields in (dict(REPORT, expected=OWNER), dict(REPORT, status="ok"),
                       dict(REPORT, status=MARKER), dict(REPORT, delay=300.0), dict(REPORT, delay=299),
                       dict(REPORT, delay=86701), dict(REPORT, status="blocked", delay=False),
                       dict(REPORT, status="blocked"), dict(REPORT, error=MARKER), dict(REPORT, seen=SEEN),
                       dict(REPORT, next=SEEN), dict(REPORT, healthRevision=None),
                       dict(REPORT, consent=MARKER), dict(REPORT, version=MARKER),
                       *({k: v for k, v in REPORT.items() if k != field} for field in REPORT)):
            with self.subTest(fields=fields), self.assertRaises(Problem) as failure:
                self.api.sync("health", SOURCE, "drive", **fields)
            self.assertNotIn(MARKER, str(failure.exception))
        for interval in (None, False, 299, 86401, 300.0, MARKER):
            with self.assertRaises(Problem):
                self.api.sync("apply", SOURCE, "drive", interval=interval, **APPLY)
        self.api._post.assert_not_called()

    def test_no_unrecognized_data_reaches_status(self):
        current = dict(LINK, healthRevision=REVISION, health=None)
        self.send("status", {}, current)
        self.send("status", {}, dict(current, enabled=False, health=BLOCKED))
        self.rejected("status", {}, dict(current, health=BLOCKED))
        for bad in (dict(LINK, health=None), dict(LINK, healthRevision=REVISION),
                    dict(current, healthRevision=MARKER), dict(current, error=MARKER),
                    dict(current, health=OK), dict(current, health=RETRY, enabled=False)):
            self.rejected("status", {}, bad)
        for valid in (None, OK, BLOCKED, RETRY):
            self.assertEqual(sync_api.health(valid), valid)
        for invalid in (False, [], {}, dict(RETRY, error=MARKER), dict(RETRY, status=MARKER),
                        dict(RETRY, seen=True), dict(RETRY, seen=-1), dict(RETRY, next=SEEN + 300001),
                        dict(RETRY, next=10**14), dict(RETRY, next=SEEN + 86701000),
                        dict(OK, next=SEEN + 86401000), dict(BLOCKED, next=False), dict(BLOCKED, next=SEEN)):
            self.rejected("status", {}, dict(current, health=invalid))

    def test_enable_and_stop_never_inherit_health(self):
        cleared = dict(LINK, version=UPDATED, healthRevision=ROTATED, health=None)
        self.send("enable", dict(version=VERSION), cleared)
        self.send("stop", dict(consent=CONSENT), dict(cleared, enabled=False))
        self.rejected("enable", dict(version=VERSION), dict(cleared, health=BLOCKED))
        self.rejected("stop", dict(consent=CONSENT), dict(cleared, enabled=False, health=RETRY))

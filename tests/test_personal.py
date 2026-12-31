"""One-time private imports, simulated entirely in memory."""

import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

from runtime.personal.client import Problem
from runtime.personal.sources import calendar_sources, drive_source, github_source, load
from runtime.personal.__main__ import options, run


NOW = datetime(2026, 3, 5, 12, 0, tzinfo=timezone.utc)
BEFORE = dict(revision="11101101-6705-4ebe-9786-acf0001fbd82", calendar=4)
CAL = dict(id="work@example.org", summary="Team", timeZone="America/New_York", accessRole="owner")
EVENT = dict(id="one", status="confirmed", summary="Review", start={"dateTime": "2026-03-06T09:00:00-05:00"},
             end={"dateTime": "2026-03-06T10:00:00-05:00"}, description="private notes", attendees=["someone"])
FOLDER = dict(id="abc_1", name="Documents", mimeType="application/vnd.google-apps.folder", trashed=False)
FILE = dict(id="file_1", name="Brief", mimeType="application/pdf", modifiedTime="2026-02-01T12:00:00Z")
REPO = dict(id="R_xyz", nameWithOwner="studio/app")
ISSUE = dict(id="I_one", title="Release checklist", number=12, updatedAt="2026-03-01T12:00:00Z")
DEST = ["--save", "--tenant", "studio", "--username", "tester"]


class Sources(unittest.TestCase):
    def test_calendar_recurrence_bound_and_dst(self):
        client = Mock()
        all_day = dict(id="two", status="confirmed", summary="Day out",
                       start=dict(date="2026-03-08"), end=dict(date="2026-03-09"))
        client.get.side_effect = [{"items": [CAL]}, {"items": [EVENT, all_day, {"status": "cancelled"}]}]
        source, = calendar_sources(client)
        snapshot = load(client, source, NOW, 7)
        path, = client.get.call_args.args
        self.assertIn("work%40example.org", path)
        params = client.get.call_args.kwargs
        self.assertEqual(params["singleEvents"], "true")
        self.assertEqual(params["orderBy"], "startTime")
        self.assertNotIn("description", params["fields"])
        self.assertNotIn("attendees", params["fields"])
        first, second = snapshot.rows
        self.assertEqual(first.start, int(datetime(2026, 3, 6, 14, tzinfo=timezone.utc).timestamp() * 1000))
        self.assertEqual(second.end - second.start, 23 * 3600000)
        self.assertNotIn("private notes", repr(snapshot))

    def test_malformed_and_duplicate_events_fail_closed(self):
        client = Mock()
        client.get.return_value = {"items": [CAL]}
        source, = calendar_sources(client)
        for items in ([EVENT, EVENT], [dict(EVENT, summary="Hidden\x1b[2J")],
                      [dict(EVENT, start=dict(dateTime="2026-03-06T12:00:00"))],
                      [dict(EVENT, end=EVENT["start"])], [dict(EVENT, status="invalid")]):
            client.get.return_value = {"items": items}
            with self.assertRaises(Problem):
                load(client, source, NOW, 7)

    def test_drive_only_bound_folder_metadata(self):
        client = Mock()
        client.get.side_effect = [FOLDER, {"files": [FILE], "nextPageToken": "ignored"}]
        source = drive_source(client, "abc_1")
        snapshot = load(client, source, NOW, 7)
        self.assertTrue(snapshot.more)
        self.assertIn("Brief", snapshot.rows[0].title)
        query = client.get.call_args.kwargs
        self.assertIn("'abc_1' in parents", query["q"])
        self.assertNotIn("webViewLink", query["fields"])
        self.assertNotIn("alt", query)
        with self.assertRaises(Problem):
            drive_source(client, "folder' or trashed=true")
        self.assertEqual(client.get.call_count, 2)

    def test_github_queries_only_named_repo_issue_metadata(self):
        client = Mock()
        client.query.side_effect = [dict(repository=REPO), dict(node=dict(
            REPO, issues=dict(nodes=[ISSUE], pageInfo=dict(hasNextPage=False))))]
        source = github_source(client, "studio/app")
        snapshot = load(client, source, NOW, 7)
        query, variables = client.query.call_args.args
        self.assertEqual(variables, {"id": REPO["id"]})
        self.assertNotIn("body", query)
        self.assertIn("OPEN", query)
        self.assertIn("Release checklist", snapshot.rows[0].title)
        with self.assertRaises(Problem):
            github_source(client, "studio/app/other")
        self.assertEqual(client.query.call_count, 2)


class Consent(unittest.TestCase):
    def simulate(self, answers, flags, responses):
        self.api = Mock()
        self.api.get.side_effect = responses
        self.account = Mock()
        self.account.read.return_value = BEFORE
        self.output = []
        answers = iter(answers)
        with patch("runtime.personal.__main__.Remote", return_value=self.api), \
                patch("runtime.personal.__main__.Agenda", return_value=self.account):
            run(options(flags), ask=lambda _: next(answers), secret=lambda _: "test-only",
                show=self.output.append, now=NOW)

    def test_declined_source_never_fetches_details(self):
        self.simulate([""], ["--calendar"], [{"items": [CAL]}])
        self.assertEqual(self.api.get.call_count, 1)
        self.account.login.assert_not_called()

    def test_plain_preview_never_calls_ratchet(self):
        self.simulate(["READ 1"], ["--calendar"], [{"items": [CAL]}, {"items": [EVENT]}])
        self.assertEqual(self.api.get.call_count, 2)
        self.account.login.assert_not_called()
        self.assertIn("Review", str(self.output))
        self.assertNotIn("private notes", str(self.output))

    def test_replace_checks_selection_and_exact_payload(self):
        self.simulate(["READ 1", "1", "REPLACE 4 WITH 1"], ["--calendar", *DEST],
                      [{"items": [CAL]}, {"items": [EVENT]}] * 2)
        before, events = self.account.replace.call_args.args
        self.assertEqual(before, BEFORE)
        self.assertEqual(set(events[0]), {"id", "title", "start", "end"})
        self.assertRegex(events[0]["id"], "^[a-f0-9]{32}$")
        self.assertNotIn("work@example.org", str(events))
        self.assertEqual(self.api.get.call_count, 4)
        self.account.logout.assert_called_once()

    def test_cancel_or_changed_event_never_writes(self):
        preview = [{"items": [CAL]}, {"items": [EVENT]}]
        self.simulate(["READ 1", "1", "yes"], ["--calendar", *DEST], preview)
        self.account.replace.assert_not_called()
        self.account.logout.assert_called_once()
        with self.assertRaises(Problem):
            self.simulate(["READ 1", "1", "REPLACE 4 WITH 1"], ["--calendar", *DEST],
                          preview + [{"items": [CAL]}, {"items": [dict(EVENT, summary="Changed")]}])
        self.account.replace.assert_not_called()
        self.account.logout.assert_called_once()

    def test_final_review_distinguishes_selected_rows_and_unseen_pages(self):
        pages = [{"items": [CAL]}, {"items": [EVENT], "nextPageToken": "opaque-calendar"},
                 FOLDER, {"files": [FILE, dict(FILE, id="other", name="Other")]}]
        self.simulate(["READ 1", "ALL", "READ", "2", "2026-03-06T12:30+01:00", ""],
                      ["--calendar", "--drive", "abc_1", *DEST], pages)
        summary = self.output[-3:-1]
        self.assertIn("calendar · Team · Selected 1 of 1 shown. Later pages are excluded.", summary)
        self.assertIn("drive · Documents · Selected 1 of 2 shown.", summary)
        self.assertNotIn("opaque-calendar", str(self.output))
        self.assertEqual(self.api.get.call_count, 4)
        self.account.replace.assert_not_called()
        self.account.logout.assert_called_once()

    def test_drive_more_pages_change_aborts_after_review(self):
        pages = [FOLDER, {"files": [FILE], "nextPageToken": "opaque-drive"}, FOLDER, {"files": [FILE]}]
        with self.assertRaisesRegex(Problem, "source changed"):
            self.simulate(["READ", "ALL", "2026-03-06T12:30+01:00", "REPLACE 4 WITH 1"],
                          ["--drive", "abc_1", *DEST], pages)
        self.assertIn("drive · Documents · Selected 1 of 1 shown. Later pages are excluded.", self.output)
        self.assertNotIn("opaque-drive", str(self.output))
        self.assertEqual(self.api.get.call_count, 4)
        self.account.replace.assert_not_called()
        self.account.logout.assert_called_once()

    def test_explicit_drive_reminder(self):
        self.simulate(["READ", "1", "2026-03-06T12:30+01:00", "REPLACE 4 WITH 1"],
                      ["--drive", "abc_1", *DEST], [FOLDER, {"files": [FILE]}] * 2)
        event, = self.account.replace.call_args.args[1]
        self.assertIn("Brief", event["title"])
        self.assertEqual(event["end"] - event["start"], 15 * 60000)


if __name__ == "__main__":
    unittest.main()

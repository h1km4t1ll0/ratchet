"""Synthetic Google Calendar snapshots for the unattended reader."""

from datetime import datetime, timezone
import unittest
from unittest.mock import Mock

from runtime.personal.client import Problem
from runtime.personal.sources import Row
from runtime.personal.sync_calendar import collect


NOW = datetime(2026, 3, 5, 12, tzinfo=timezone.utc)
ID = "work+team@example.org"
CALENDAR = dict(id=ID, accessRole="owner", timeZone="America/New_York")
PAGE = dict(accessRole="owner", timeZone=CALENDAR["timeZone"], updated="2026-03-04T22:32:11.123Z")
END = dict(PAGE, items=[], nextSyncToken="complete")
EVENT = dict(id="one", status="confirmed", summary="Team check-in",
             start={"dateTime": "2026-03-05T06:00:00-05:00"},
             end={"dateTime": "2026-03-05T08:00:00-05:00"})
DAY = dict(id="two", status="tentative", summary="Time off",
           start={"date": "2026-03-08"}, end={"date": "2026-03-09"})


def read(*responses):
    api = Mock()
    api.get.side_effect = responses
    return collect(api, ID, NOW, 7)


class CalendarSnapshots(unittest.TestCase):
    def test_scoped_full_window_with_short_and_empty_pages(self):
        api = Mock()
        api.get.side_effect = [
            CALENDAR, dict(PAGE, items=[dict(EVENT, description="sensitive")], nextPageToken="first"),
            dict(PAGE, items=[], nextPageToken="second"),
            dict(END, items=[DAY, dict(id="cancelled", status="cancelled")]),
        ]
        first, second = collect(api, ID, NOW, 7)
        noon = int(NOW.timestamp()) * 1000
        self.assertEqual(first, Row("one", "Team check-in", noon - 3600000, noon + 3600000))
        self.assertEqual(second.title, "Tentative · Time off")
        self.assertEqual(second.end - second.start, 23 * 3600000)
        metadata, *pages = api.get.call_args_list
        self.assertEqual(metadata.args, ("/calendar/v3/users/me/calendarList/work%2Bteam%40example.org",))
        self.assertEqual([page.kwargs.get("pageToken") for page in pages], [None, "first", "second"])
        for page in pages:
            self.assertEqual(page.args, ("/calendar/v3/calendars/work%2Bteam%40example.org/events",))
            self.assertEqual(page.kwargs["timeMin"], NOW.isoformat())
            self.assertEqual(page.kwargs["timeMax"], "2026-03-12T12:00:00+00:00")
            self.assertEqual(page.kwargs["singleEvents"], "true")
            self.assertEqual(page.kwargs["showDeleted"], "false")
            self.assertNotIn("syncToken", page.kwargs)
            for key in ("description", "attendees", "conferenceData", "location"):
                self.assertNotIn(key, page.kwargs["fields"])

    def test_updates_keep_identity_and_deletion_requires_full_snapshot(self):
        original, = read(CALENDAR, dict(END, items=[EVENT]))
        changed, = read(CALENDAR, dict(END, items=[dict(EVENT, summary="Revised")]))
        self.assertEqual(original.identifier, changed.identifier)
        self.assertEqual(changed.title, "Revised")
        self.assertEqual(read(CALENDAR, dict(END, items=[dict(id="one", status="cancelled")])), ())
        self.assertEqual(read(CALENDAR, END), ())
        with self.assertRaises(Problem):
            read(CALENDAR, dict(PAGE, items=[]))
        with self.assertRaises(Problem):
            read(CALENDAR, dict(PAGE, nextSyncToken="missing-items"))

    def test_bad_arguments_are_rejected_before_fetching(self):
        api = Mock()
        for identifier in ("primary", "PRIMARY", "", "primary ", ".", "../one", "x/y", "x\n", None):
            with self.assertRaises(Problem):
                collect(api, identifier, NOW, 7)
        for days in (0, 91, True, 1.5):
            with self.assertRaises(Problem):
                collect(api, ID, NOW, days)
        with self.assertRaises(Problem):
            collect(api, ID, NOW.replace(tzinfo=None), 7)
        api.get.assert_not_called()

    def test_exact_owner_and_valid_zone_required_before_events(self):
        for changes in (dict(id="another"), dict(accessRole="writer"), dict(deleted=True),
                        dict(timeZone="../invalid"), dict(timeZone=None)):
            with self.assertRaises(Problem):
                read(dict(CALENDAR, **changes))

    def test_reject_incomplete_stale_duplicate_or_revoked_pages(self):
        first = dict(PAGE, items=[EVENT], nextPageToken="next")
        for tail in (dict(END, accessRole="reader"), dict(END, timeZone="UTC"),
                     dict(END, updated="2026-03-04T22:32:00Z"), dict(END, updated=None),
                     dict(END, items=[EVENT]), dict(END, items=[dict(id="one", status="cancelled")]),
                     dict(END, items=None), dict(END, items=[None]), dict(END, nextSyncToken=None),
                     dict(END, nextPageToken="other"), dict(PAGE, items=[], nextPageToken="next"),
                     dict(PAGE, items=[], nextPageToken=""), dict(PAGE, items=[], nextPageToken=5),
                     Problem("offline")):
            with self.subTest(tail=tail), self.assertRaises(Problem):
                read(CALENDAR, first, tail)

    def test_reject_stale_order_and_invalid_revision(self):
        with self.assertRaises(Problem):
            read(CALENDAR, dict(PAGE, items=[DAY], nextPageToken="next"), dict(END, items=[EVENT]))
        with self.assertRaises(Problem):
            read(CALENDAR, dict(END, updated="2026-03-04T22:32:00+00:60"))

    def test_no_truncation_or_unbounded_paging(self):
        hundred = [dict(EVENT, id=str(i)) for i in range(100)]
        self.assertEqual(len(read(CALENDAR, dict(END, items=hundred))), 100)
        with self.assertRaises(Problem):
            read(CALENDAR, dict(PAGE, items=hundred, nextPageToken="more"), dict(END, items=[DAY]))
        with self.assertRaises(Problem):
            read(CALENDAR, *(dict(PAGE, items=[], nextPageToken=str(i)) for i in range(10)))

    def test_invalid_or_unrelated_events_cannot_replace_the_snapshot(self):
        for invalid in (dict(EVENT, summary="unsafe\x1b"), dict(EVENT, id=""), dict(EVENT, status="other"),
                        dict(EVENT, start=DAY["start"]), dict(EVENT, end=EVENT["start"]),
                        dict(EVENT, start=dict(dateTime="2026-03-05T04:00:00+00:75")),
                        dict(DAY, start=dict(date="20260308")),
                        dict(DAY, start=dict(date="2026-04-04"), end=dict(date="2026-04-05"))):
            with self.assertRaises(Problem):
                read(CALENDAR, dict(END, items=[invalid]))


if __name__ == "__main__":
    unittest.main()

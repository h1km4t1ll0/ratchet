"""Drive sync snapshots against an in-memory Google API."""

from datetime import datetime, timezone
import unittest
from unittest.mock import Mock

from runtime.personal.client import Problem
from runtime.personal.sources import FOLDER, SHORTCUT, Row
from runtime.personal.sync_drive import collect


NOW = datetime(2026, 3, 5, 12, 0, tzinfo=timezone.utc)
ID = "doc_1-A"
SOURCE = dict(id=ID, mimeType=FOLDER, trashed=False, version="1", capabilities={"canListChildren": True})
FILE = dict(id="file_1", name="Brief", mimeType="application/pdf", parents=[ID],
            trashed=False, modifiedTime="2026-02-01T12:00:00.000Z")
THIRD_PARTY = "application/vnd.google-apps.drive-sdk"


def page(*files, **fields):
    return dict(files=list(files), incompleteSearch=False, **fields)


class DriveSync(unittest.TestCase):
    def read(self, *responses, identifier=ID):
        self.api = Mock()
        self.api.get.side_effect = responses
        return collect(self.api, identifier, NOW, 7)

    def test_consumes_empty_intermediate_page_and_limits_requested_metadata(self):
        older = dict(FILE, id="a", name="Older", modifiedTime="2024-01-01T12:01:01+05:00")
        rows = self.read(SOURCE, page(dict(FILE, description="sensitive"), nextPageToken="first"),
                         page(nextPageToken="second"), page(older), SOURCE)
        self.assertEqual(rows, (Row("a", "Drive · Older", changed=older["modifiedTime"]),
                                Row("file_1", "Drive · Brief", changed=FILE["modifiedTime"])))
        before, first, second, last, after = self.api.get.call_args_list
        self.assertEqual(before, after)
        self.assertEqual(before.args, ("/drive/v3/files/" + ID,))
        self.assertNotIn("name", before.kwargs["fields"])
        self.assertEqual(first.args, ("/drive/v3/files",))
        self.assertIn(f"'{ID}' in parents", first.kwargs["q"])
        for excluded in (FOLDER, SHORTCUT, THIRD_PARTY):
            self.assertIn(f"mimeType != '{excluded}'", first.kwargs["q"])
        self.assertIn("trashed = false", first.kwargs["q"])
        self.assertEqual(first.kwargs["orderBy"], "modifiedTime desc")
        self.assertNotIn("pageToken", first.kwargs)
        self.assertNotIn("alt", first.kwargs)
        for field in ("description", "webViewLink", "owners", "permissions", "shortcutDetails"):
            self.assertNotIn(field, first.kwargs["fields"])
        self.assertEqual(second.kwargs, dict(first.kwargs, pageToken="first"))
        self.assertEqual(last.kwargs, dict(first.kwargs, pageToken="second"))

    def test_renames_keep_identity_and_deletion_requires_complete_empty_listing(self):
        original, = self.read(SOURCE, page(FILE), SOURCE)
        renamed, = self.read(SOURCE, page(dict(FILE, name="Revision")), SOURCE)
        self.assertEqual(original.identifier, renamed.identifier)
        self.assertNotEqual(original.title, renamed.title)
        self.assertEqual(self.read(SOURCE, page(), SOURCE), ())
        for invalid in (None, {}, {"incompleteSearch": False}, {"files": []}, {"files": None},
                        {"files": [], "incompleteSearch": 0}, {"files": [], "incompleteSearch": True}):
            with self.subTest(invalid=invalid), self.assertRaises(Problem):
                self.read(SOURCE, invalid, SOURCE)

    def test_alias_or_query_injection_never_leaves_client(self):
        for identifier in ("root", "appDataFolder", "folder' or trashed=true", "../files", 7, None):
            with self.subTest(identifier=identifier), self.assertRaises(Problem):
                self.read(identifier=identifier)
            self.api.get.assert_not_called()

    def test_folder_access_checked_before_and_after_read(self):
        for folder in (None, {}, dict(SOURCE, id="other"), dict(SOURCE, trashed=True),
                       dict(SOURCE, mimeType=SHORTCUT), dict(SOURCE, capabilities={"canListChildren": False}),
                       dict(SOURCE, capabilities=None), dict(SOURCE, version=1)):
            with self.subTest(folder=folder), self.assertRaises(Problem):
                self.read(folder)
            with self.subTest(folder=folder), self.assertRaises(Problem):
                self.read(SOURCE, page(FILE), folder)
        with self.assertRaises(Problem):
            self.read(SOURCE, page(), dict(SOURCE, version="2"))

    def test_wrong_parent_unexpected_type_or_bad_metadata_invalidates_entire_page(self):
        for fields in ({"parents": ["other"]}, {"parents": [ID, "other"]}, {"parents": None},
                       {"mimeType": FOLDER}, {"mimeType": SHORTCUT}, {"mimeType": THIRD_PARTY},
                       {"mimeType": ""}, {"trashed": True}, {"trashed": 0}, {"id": ID}, {"id": "bad/id"},
                       {"name": "\u202ehidden"}, {"modifiedTime": "2024-02-30T00:00:00Z"},
                       {"modifiedTime": "2024-02-20T00:00:00+00:60"},
                       {"modifiedTime": "2024-02-20T00:00:00"}, {"modifiedTime": None}):
            with self.subTest(fields=fields), self.assertRaises(Problem):
                self.read(SOURCE, page(dict(FILE, id="valid"), dict(FILE, **fields)), SOURCE)

    def test_invalid_or_repeated_tokens_and_stale_results_reject_partial_rows(self):
        for token in ("", None, 0, "\n", "x" * 4097):
            with self.subTest(token=token), self.assertRaises(Problem):
                self.read(SOURCE, page(FILE, nextPageToken=token), SOURCE)
        initial = page(FILE, nextPageToken="A")
        for tail in (page(FILE), page(nextPageToken="A"), page(None), Problem("Refused"),
                     page(dict(FILE, id="other", modifiedTime="2026-02-01T12:00:00.000001Z")),
                     page(dict(FILE, id="other", modifiedTime="2026-02-02T12:00:00Z"))):
            with self.subTest(tail=tail), self.assertRaises(Problem):
                self.read(SOURCE, initial, tail, SOURCE)

    def test_limits_apply_across_pages(self):
        files = [dict(FILE, id=f"id_{index}") for index in range(100)]
        self.assertEqual(len(self.read(SOURCE, page(*files), SOURCE)), 100)
        with self.assertRaises(Problem):
            self.read(SOURCE, page(*files, nextPageToken="A"), page(FILE), SOURCE)
        with self.assertRaises(Problem):
            self.read(SOURCE, *(page(nextPageToken=str(i)) for i in range(10)))
        self.assertEqual(self.api.get.call_count, 11)

    def test_shared_drive_search_is_scoped_to_the_verified_folder_drive(self):
        folder = dict(SOURCE, driveId="shared_1")
        self.read(folder, page(FILE), folder)
        query = self.api.get.call_args_list[1].kwargs
        self.assertEqual(query["corpora"], "drive")
        self.assertEqual(query["driveId"], "shared_1")
        self.assertEqual(query["includeItemsFromAllDrives"], "true")
        with self.assertRaises(Problem):
            self.read(folder, page(), dict(folder, driveId="shared_2"))


if __name__ == "__main__":
    unittest.main()

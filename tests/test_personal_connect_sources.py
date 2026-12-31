"""One-page collection consent and revalidation without reading collection contents."""

from unittest import TestCase
from unittest.mock import Mock

from runtime.personal.client import Problem
from runtime.personal.connect_sources import choices, verify
from runtime.personal.sources import FOLDER, Source


CALENDAR = dict(id="team+#42@example.test", accessRole="owner", summary="Team", timeZone="UTC")
DRIVE = dict(id="folder_1", name="Docs", mimeType=FOLDER, trashed=False, capabilities=dict(canListChildren=True))
REPO = dict(id="R_123", nameWithOwner="Studio/App", owner=dict(id="U_123"), isPrivate=False, hasIssuesEnabled=True)


def folders(*rows):
    return dict(incompleteSearch=False, files=list(rows))


def repositories(*rows):
    return dict(viewer=dict(id="U_123", repositories=dict(nodes=list(rows))))


class CollectionChoice(TestCase):
    def setUp(self):
        self.api = Mock()

    def test_calendar_owner_metadata_and_escaped_lookup(self):
        page = dict(items=[CALENDAR, dict(CALENDAR, accessRole="writer"), dict(CALENDAR, deleted=True)],
                    nextPageToken="more")
        self.api.get.side_effect = [page, CALENDAR]
        choice, = choices("calendar", self.api)
        self.assertEqual(choice, Source("calendar", CALENDAR["id"], "Team", "UTC"))
        self.assertEqual(verify(self.api, choice), choice.identifier)
        listing, lookup = self.api.get.call_args_list
        self.assertEqual(listing.kwargs["minAccessRole"], "owner")
        self.assertEqual(listing.kwargs["maxResults"], 100)
        self.assertEqual(lookup.args, ("/calendar/v3/users/me/calendarList/team%2B%2342%40example.test",))
        for call in (listing, lookup):
            self.assertNotIn("events", str(call))

    def test_folder_capability_and_metadata_only(self):
        page = folders(DRIVE, dict(DRIVE, capabilities=dict(canListChildren=False)),
                       dict(DRIVE, trashed=True), dict(DRIVE, mimeType="text/plain"))
        self.api.get.side_effect = [dict(page, nextPageToken="more"), DRIVE]
        choice, = choices("drive", self.api)
        self.assertEqual(choice, Source("drive", "folder_1", "Docs"))
        self.assertEqual(verify(self.api, choice), "folder_1")
        listing, lookup = self.api.get.call_args_list
        self.assertEqual(listing.kwargs["pageSize"], 100)
        self.assertIn(FOLDER, listing.kwargs["q"])
        self.assertIn("trashed = false", listing.kwargs["q"])
        self.assertEqual(lookup.args, ("/drive/v3/files/folder_1",))
        for call in (listing, lookup):
            self.assertNotIn("alt", call.kwargs)
            self.assertNotIn("description", call.kwargs["fields"])
            self.assertIn("canListChildren", call.kwargs["fields"])

    def test_github_owned_public_repository_by_name_and_node(self):
        page = repositories(REPO, dict(REPO, owner=dict(id="U_other")),
                            dict(REPO, isPrivate=True), dict(REPO, hasIssuesEnabled=False))
        self.api.query.side_effect = [page, dict(viewer=dict(id="U_123"), repository=REPO)]
        choice, = choices("github", self.api)
        self.assertEqual(choice, Source("github", "R_123", "Studio/App"))
        self.assertEqual(verify(self.api, choice), "R_123")
        listing, lookup = self.api.query.call_args_list
        for part in ("ownerAffiliations:[OWNER]", "privacy:PUBLIC", "hasIssuesEnabled:true", "first:100"):
            self.assertIn(part, listing.args[0])
        self.assertIn("followRenames:false", lookup.args[0])
        self.assertEqual(lookup.args[1], dict(owner="Studio", name="App"))
        for call in (listing, lookup):
            for content in ("issues(", "mutation", "description", "comments"):
                self.assertNotIn(content, call.args[0])

    def test_github_viewer_must_still_match_the_authenticated_subject(self):
        self.api.query.return_value = repositories(REPO)
        with self.assertRaises(Problem):
            choices("github", self.api, expected_owner="U_other")
        choice, = choices("github", self.api, expected_owner="U_123")
        self.api.query.return_value = dict(viewer=dict(id="U_123"), repository=REPO)
        with self.assertRaises(Problem):
            verify(self.api, choice, expected_owner="U_other")

    def test_changed_google_metadata_must_be_reviewed_again(self):
        for service, page, row, changes in (
            ("drive", folders(DRIVE), DRIVE, [dict(id="new"), dict(name="Other"), dict(trashed=True),
                                              dict(capabilities={}), dict(mimeType="text/plain")]),
            ("calendar", dict(items=[CALENDAR]), CALENDAR, [dict(id="new"), dict(summary="Other"),
                dict(accessRole="reader"), dict(timeZone="Europe/London"), dict(deleted=True)]),
        ):
            self.api.get.return_value = page
            choice, = choices(service, self.api)
            for change in changes:
                self.api.get.return_value = dict(row, **change)
                with self.subTest(service=service, change=change), self.assertRaises(Problem):
                    verify(self.api, choice)

    def test_owner_transfer_rename_replacement_and_eligibility_loss(self):
        self.api.query.return_value = repositories(REPO)
        choice, = choices("github", self.api)
        for change in (dict(id="R_other"), dict(nameWithOwner="Studio/app"), dict(isPrivate=True),
                       dict(owner=dict(id="U_other")), dict(hasIssuesEnabled=False), dict(isPrivate=0)):
            self.api.query.return_value = dict(viewer=dict(id="U_123"), repository=dict(REPO, **change))
            with self.subTest(change=change), self.assertRaises(Problem):
                verify(self.api, choice)

    def test_aliases_or_unknown_services_never_enter_requests(self):
        for service, identifier in (("calendar", "primary"), ("calendar", ".."), ("calendar", "a?b"),
                                    ("drive", "ROOT"), ("drive", "appDataFolder"), ("drive", "/files"),
                                    ("github", "studio/.."), ("github", "one/two/three"), ("other", "x")):
            with self.subTest(identifier=identifier), self.assertRaises(Problem):
                verify(self.api, Source(service, identifier, "Team"))
        with self.assertRaises(Problem):
            choices("other", self.api)
        self.assertEqual(self.api.mock_calls, [])

    def test_invalid_or_duplicate_metadata_cannot_be_chosen(self):
        for service, page in (
            ("drive", folders(dict(DRIVE, name="unsafe\x1b[31m"))),
            ("drive", folders(dict(DRIVE, id="root"))),
            ("drive", folders(DRIVE, dict(DRIVE, name="Duplicate"))),
            ("drive", dict(folders(DRIVE), incompleteSearch=True)),
            ("calendar", dict(items=[dict(CALENDAR, summary="unsafe\u202e")])),
            ("calendar", dict(items=[dict(CALENDAR, timeZone="../UTC")])),
            ("calendar", dict(items=[dict(CALENDAR, id="PRIMARY")])),
            ("calendar", dict(items=[CALENDAR, CALENDAR])),
            ("github", repositories(dict(REPO, id="id\n"))),
            ("github", repositories(REPO, dict(REPO, nameWithOwner="Studio/Other"))),
            ("github", repositories(REPO, dict(REPO, nameWithOwner="studio/app", id="R_other"))),
            ("github", repositories(dict(REPO, nameWithOwner="studio/.."))),
        ):
            self.api.get.return_value = self.api.query.return_value = page
            with self.subTest(service=service, page=page), self.assertRaises(Problem):
                choices(service, self.api)

    def test_equal_folder_names_are_distinct_and_paging_stops_at_100(self):
        rows = [dict(DRIVE, id=f"folder_{i}") for i in range(100)]
        self.api.get.return_value = dict(folders(*rows), nextPageToken="more")
        selected = choices("drive", self.api)
        self.assertEqual([item.identifier for item in selected], [item["id"] for item in rows])
        self.api.get.assert_called_once()

    def test_malformed_and_oversize_first_pages(self):
        for service, page in (("calendar", dict(items=[CALENDAR] * 101)), ("drive", folders(*[DRIVE] * 101)),
                              ("github", repositories(*[REPO] * 101))):
            for response in (None, {}, [], page):
                self.api.get.return_value = self.api.query.return_value = response
                with self.subTest(service=service), self.assertRaises(Problem):
                    choices(service, self.api)

"""Offline GitHub snapshots for the persistent account connector."""

from datetime import datetime, timezone
from unittest import TestCase
from unittest.mock import Mock

from runtime.personal.client import Problem, Revoked
from runtime.personal.sources import Row
from runtime.personal.sync_github import collect, resolve


NOW = datetime(2026, 3, 5, 12, 0, tzinfo=timezone.utc)
NAME = "studio/app"
REPO = dict(id="R_xyz", nameWithOwner="Studio/App", hasIssuesEnabled=True)
UPDATED = "2026-03-01T12:00:00Z"


def issue(number, **changes):
    base = dict(id=f"I_{number}", title="Check release", number=number, updatedAt=UPDATED, state="OPEN")
    return {**base, **changes}


def page(items, *, total=None, more=False, cursor="cursor", **repository):
    info = dict(hasNextPage=more, endCursor=cursor)
    issues = dict(nodes=items, totalCount=len(items) if total is None else total, pageInfo=info)
    return dict(node={**REPO, **repository, "issues": issues})


class GithubSnapshot(TestCase):
    def setUp(self):
        self.api = Mock()

    def snapshot(self, *pages):
        self.api.query.side_effect = pages
        return collect(self.api, NAME, NOW, 7, expected_id=REPO["id"])

    def test_bind_by_exact_repository_without_reading_issue_data(self):
        self.api.query.return_value = dict(repository=REPO)
        self.assertEqual(resolve(self.api, NAME), "R_xyz")
        query, variables = self.api.query.call_args.args
        self.assertEqual(variables, {"owner": "studio", "name": "app"})
        self.assertIn("followRenames:false", query)
        self.assertNotIn("issues(", query)
        self.api.query.reset_mock()
        for value in ("studio", "studio/other/app", "studio/app?foo", "studio/..", None):
            with self.assertRaises(Problem):
                resolve(self.api, value)
        self.api.query.assert_not_called()

    def test_resolve_refuses_renames_disabled_issues_and_access_loss(self):
        for repo in (None, {}, dict(REPO, nameWithOwner="other/app"), dict(REPO, id=""),
                     dict(REPO, hasIssuesEnabled=False)):
            self.api.query.return_value = dict(repository=repo)
            with self.assertRaises(Problem):
                resolve(self.api, NAME)

    def test_browser_connection_requires_the_same_public_owner_on_every_page(self):
        public = dict(isPrivate=False, owner=dict(id="U_fixture"))
        self.api.query.return_value = dict(repository=dict(REPO, **public))
        self.assertEqual(resolve(self.api, NAME, public_owner="U_fixture"), "R_xyz")
        for changed in (dict(public, isPrivate=True), dict(public, owner=dict(id="U_other")), {}):
            self.api.query.return_value = dict(repository=dict(REPO, **changed))
            with self.assertRaises(Revoked):
                resolve(self.api, NAME, public_owner="U_fixture")
            self.api.query.return_value = page([issue(2)], **changed)
            with self.assertRaises(Revoked):
                collect(self.api, NAME, NOW, 7, expected_id="R_xyz", public_owner="U_fixture")

    def test_unbound_call_resolves_before_fetching(self):
        self.api.query.side_effect = [dict(repository=REPO), page([issue(2)])]
        self.assertEqual(collect(self.api, NAME, NOW, 7),
                         (Row("I_2", "GitHub #2 · Check release", changed=UPDATED),))

    def test_complete_metadata_only_pagination_at_limit(self):
        items = [issue(i) for i in range(1, 101)]
        rows = self.snapshot(page(items[:50], total=100, more=True, cursor="next"),
                             page(items[50:], total=100))
        self.assertEqual({row.identifier for row in rows}, {item["id"] for item in items})
        first, second = self.api.query.call_args_list
        query, variables = first.args
        self.assertTrue(query.startswith("query "))
        self.assertIn("states:[OPEN]", query)
        self.assertIn("node(id:$id)", query)
        for private in ("body", "comments", "author", "mutation"):
            self.assertNotIn(private, query)
        self.assertEqual(variables, dict(id="R_xyz", after=None, first=50))
        self.assertEqual(second.args[1], dict(variables, after="next"))

    def test_edited_and_closed_issues_across_complete_reads(self):
        before, = self.snapshot(page([issue(3)]))
        after, = self.snapshot(page([issue(3, title="Update", updatedAt="2026-03-02T00:00:00Z")]))
        self.assertEqual(after.identifier, before.identifier)
        self.assertNotEqual(after.title, before.title)
        self.assertNotEqual(after.changed, before.changed)
        self.assertEqual(self.snapshot(page([], cursor=None)), ())

    def test_partial_or_malformed_data_never_means_empty(self):
        for invalid in (None, {}, {"node": None}, dict(node=REPO), page([], total=1, cursor=None),
                        page([issue(1)], total=True), page([issue(1)], total=101),
                        page([issue(1)], more=True), page([issue(1)], cursor=None),
                        page([issue(1)], more=0), page([issue(1)], total=2),
                        page([issue(1)], id="R_new"), page([issue(1)], nameWithOwner="other/app"),
                        page([], cursor=None, hasIssuesEnabled=False)):
            with self.subTest(invalid=invalid), self.assertRaises(Problem):
                self.snapshot(invalid)

    def test_bad_issues_reject_entire_snapshot(self):
        for invalid in (None, {}, issue(2, id="I_1"), issue(1, id="I_2"), issue(2, id=""),
                        issue(True), issue(-1), issue(2, title="private\x1b[2J"),
                        issue(2, updatedAt="yesterday"), issue(2, updatedAt="2026-03-01T10:00:00+00:60"),
                        issue(2, updatedAt="2026-03-01T10:00Z"), issue(2, state="CLOSED")):
            with self.subTest(invalid=invalid), self.assertRaises(Problem) as failure:
                self.snapshot(page([issue(1), invalid]))
            self.assertNotIn("private", str(failure.exception))

    def test_stale_or_incomplete_second_page_preserves_failure(self):
        items = [issue(i) for i in range(1, 51)]
        first = page(items, total=51, more=True, cursor="next")
        for last in (page([issue(51)], total=51, cursor="next"), page([issue(1)], total=51),
                     page([issue(51)], total=51, id="R_new"), page([issue(51)], total=52),
                     page([issue(51)], total=51, more=True), page([], total=51, cursor=None),
                     page([issue(51, updatedAt="2026-03-02T12:00:00Z")], total=51),
                     Problem("Access revoked.")):
            with self.subTest(last=last), self.assertRaises(Problem):
                self.snapshot(first, last)

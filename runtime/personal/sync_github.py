"""Read complete open-issue snapshots from one approved GitHub repository."""

from datetime import datetime
import re

from .client import Problem, Remote, Revoked
from .sources import Row, _text, timestamp


_REPOSITORY = """query BindRepository($owner:String!, $name:String!) {
  repository(owner:$owner, name:$name, followRenames:false) {
    id nameWithOwner hasIssuesEnabled isPrivate owner { id }
  }
}"""

_ISSUES = """query OpenIssues($id:ID!, $first:Int!, $after:String) {
  node(id:$id) {
    ... on Repository {
      id nameWithOwner hasIssuesEnabled isPrivate owner { id }
      issues(first:$first, after:$after, states:[OPEN], orderBy:{field:UPDATED_AT,direction:DESC}) {
        totalCount
        nodes { id title number updatedAt state }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}"""

_PAGE_SIZE = 50
_LIMIT = 100


def _validate_name(identifier):
    if (not isinstance(identifier, str)
            or not re.fullmatch(r"[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_.-]{1,100}", identifier)
            or identifier.split("/")[1] in (".", "..")):
        raise Problem("Supply a GitHub owner/repository.")


def _repository(data, field, identifier, public_owner):
    repo = data.get(field) if isinstance(data, dict) else None
    if (not isinstance(repo, dict) or repo.get("hasIssuesEnabled") is not True
            or _text(repo.get("nameWithOwner")).lower() != identifier.lower()):
        raise Problem("GitHub repository unavailable, renamed or issues disabled.")
    if public_owner is not None and (repo.get("isPrivate") is not False
                                     or not isinstance(repo.get("owner"), dict)
                                     or repo["owner"].get("id") != public_owner):
        raise Revoked("The GitHub repository is no longer public or ownership changed.")
    return repo


def resolve(api: Remote, identifier: str, *, public_owner=None) -> str:
    """Bind the approved name to its node ID without fetching issue metadata."""
    _validate_name(identifier)
    owner, name = identifier.split("/")
    data = api.query(_REPOSITORY, {"owner": owner, "name": name})
    return _text(_repository(data, "repository", identifier, public_owner).get("id"), 256)


def collect(api: Remote, identifier: str, now: datetime, days: int, *,
            expected_id: str | None = None, public_owner=None) -> tuple[Row, ...]:
    """The time window only applies to calendars. Every open issue must be present."""
    _validate_name(identifier)
    repo_id = resolve(api, identifier, public_owner=public_owner) if expected_id is None else _text(expected_id, 256)
    rows = {}
    numbers = set()
    cursors = set()
    after = total = previous = None
    for _ in range(_LIMIT // _PAGE_SIZE):
        data = api.query(_ISSUES, {"id": repo_id, "after": after, "first": _PAGE_SIZE})
        repo = _repository(data, "node", identifier, public_owner)
        issues = repo.get("issues")
        if repo.get("id") != repo_id or not isinstance(issues, dict):
            raise Problem("GitHub repository changed or unavailable.")
        count = issues.get("totalCount")
        if type(count) is not int or count < 0 or (total is not None and count != total):
            raise Problem("GitHub issue count changed or missing.")
        if count > _LIMIT:
            raise Problem("GitHub sync supports at most 100 open issues per repository.")
        total = count
        nodes, info = issues.get("nodes"), issues.get("pageInfo")
        if (not isinstance(nodes, list) or len(nodes) != min(_PAGE_SIZE, total - len(rows))
                or not isinstance(info, dict) or "endCursor" not in info
                or info.get("hasNextPage") is not (len(rows) + len(nodes) < total)):
            raise Problem("Incomplete GitHub issue page.")
        after = info["endCursor"]
        if nodes:
            after = _text(after, 1024)
            if after in cursors:
                raise Problem("Repeated GitHub page cursor.")
            cursors.add(after)
        elif after is not None:
            raise Problem("Invalid GitHub empty page.")

        for item in nodes:
            if not isinstance(item, dict) or item.get("state") != "OPEN":
                raise Problem("Expected an open GitHub issue.")
            key = _text(item.get("id"), 256)
            number = item.get("number")
            if type(number) is not int or not 1 <= number <= 2**31 - 1 or number in numbers or key in rows:
                raise Problem("Invalid or repeated GitHub issue.")
            numbers.add(number)
            changed = item.get("updatedAt")
            stamp = timestamp(changed)
            if not re.fullmatch(r"[0-9-]{10}T[0-9:]{8}(?:\.[0-9]{1,6})?(?:Z|\+00:00)", changed):
                raise Problem("Expected a UTC GitHub issue timestamp.")
            if previous is not None and stamp > previous:
                raise Problem("GitHub issue order changed.")
            previous = stamp
            title = _text(f"GitHub #{number} · " + _text(item.get("title")))
            rows[key] = Row(key, title, changed=changed)

        if len(rows) == total:
            return tuple(rows.values())
    raise Problem("Incomplete GitHub issue snapshot.")

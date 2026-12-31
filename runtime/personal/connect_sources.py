"""One bounded page of source metadata, rechecked before saving a connection."""

import re
from urllib.parse import quote

from . import sync_drive, sync_github
from .client import Problem, Remote
from .sources import FOLDER, Source, _records, _text, _zone
from .sync_auth import _subject


_LIMIT = 100
_CALENDARS = "/calendar/v3/users/me/calendarList"
_CALENDAR_FIELDS = "id,summary,timeZone,accessRole,deleted,hidden"
_FILES = "/drive/v3/files"
_FOLDER_FIELDS = "id,name,mimeType,trashed,capabilities(canListChildren)"
_REPO_FIELDS = "id nameWithOwner isPrivate hasIssuesEnabled owner { id }"
_REPOSITORIES = """query PickRepository {
  viewer {
    id
    repositories(first:%d, ownerAffiliations:[OWNER], privacy:PUBLIC, hasIssuesEnabled:true) {
      nodes { %s }
    }
  }
}""" % (_LIMIT, _REPO_FIELDS)
_REPOSITORY = """query CheckRepository($owner:String!, $name:String!) {
  viewer { id }
  repository(owner:$owner, name:$name, followRenames:false) { %s }
}""" % _REPO_FIELDS


def _object(data):
    if not isinstance(data, dict) or "error" in data or "errors" in data:
        raise Problem("Invalid collection metadata.")
    return data


def _page(data, key):
    if key not in _object(data):
        raise Problem("Missing collection list.")
    return _records(data, key, _LIMIT)


def _calendar_id(value):
    # Keep explicit identifiers compatible with the calendar worker.
    if (not re.fullmatch(r"[A-Za-z0-9_@.+#~-]+", _text(value, 512))
            or value.lower() in ("primary", ".") or ".." in value):
        raise Problem("Use an explicit Google Calendar ID.")
    return value


def _calendar(row):
    if (row.get("accessRole") != "owner" or row.get("deleted", False) is not False
            or row.get("hidden", False) is not False):
        return None
    zone = _zone(_text(row.get("timeZone"), 80))
    return Source("calendar", _calendar_id(row.get("id")), _text(row.get("summary"), 256), zone.key)


def _folder(row):
    capabilities = row.get("capabilities")
    if (row.get("mimeType") != FOLDER or row.get("trashed") is not False
            or not isinstance(capabilities, dict) or capabilities.get("canListChildren") is not True):
        return None
    return Source("drive", sync_drive._identifier(row.get("id")), _text(row.get("name"), 256))


def _repository(row, viewer):
    if (row.get("isPrivate") is not False or row.get("hasIssuesEnabled") is not True
            or _object(row.get("owner")).get("id") != viewer):
        return None
    name = row.get("nameWithOwner")
    sync_github._validate_name(name)
    # The worker requires OWNER/REPO in config. Preserve the immutable node
    # ID alongside the displayed name to detect deletion and re-creation.
    return Source("github", _subject(row.get("id")), name)


def choices(service: str, api: Remote, *, expected_owner=None) -> list[Source]:
    """Offer eligible items from the first provider page only, up to 100."""
    if service == "calendar":
        data = api.get(_CALENDARS, minAccessRole="owner", maxResults=_LIMIT,
                       fields=f"items({_CALENDAR_FIELDS})")
        candidates = map(_calendar, _page(data, "items"))
    elif service == "drive":
        data = api.get(_FILES, spaces="drive", corpora="user", supportsAllDrives="true",
                       includeItemsFromAllDrives="true", pageSize=_LIMIT, orderBy="modifiedTime desc",
                       q=f"mimeType = '{FOLDER}' and trashed = false",
                       fields=f"incompleteSearch,files({_FOLDER_FIELDS})")
        if _object(data).get("incompleteSearch") is not False:
            raise Problem("Incomplete Drive search.")
        candidates = map(_folder, _page(data, "files"))
    elif service == "github":
        data = _object(api.query(_REPOSITORIES, {}))
        viewer = _object(data.get("viewer"))
        owner = _subject(viewer.get("id"))
        if expected_owner is not None and owner != expected_owner:
            raise Problem("GitHub account changed during sign-in.")
        candidates = (_repository(row, owner) for row in _page(viewer.get("repositories"), "nodes"))
    else:
        raise Problem("Unknown source.")

    result = [item for item in candidates if item is not None]
    if service == "github":
        unique = (len({item.identifier for item in result}) == len(result)
                  and len({item.label.lower() for item in result}) == len(result))
    else:
        unique = len({item.identifier for item in result}) == len(result)
    if not unique:
        raise Problem("Duplicate collection identifiers.")
    return result


def current(service: str, api: Remote, identifier: str, *, expected_owner=None) -> Source:
    """Read only one known collection, even when it is outside the first list page."""
    if service == "calendar":
        path = _CALENDARS + "/" + quote(_calendar_id(identifier), safe="")
        item = _calendar(_object(api.get(path, fields=_CALENDAR_FIELDS)))
    elif service == "drive":
        path = _FILES + "/" + sync_drive._identifier(identifier)
        item = _folder(_object(api.get(path, supportsAllDrives="true", fields=_FOLDER_FIELDS)))
    elif service == "github":
        sync_github._validate_name(identifier)
        owner, name = identifier.split("/")
        data = _object(api.query(_REPOSITORY, {"owner": owner, "name": name}))
        viewer = _subject(_object(data.get("viewer")).get("id"))
        if expected_owner is not None and viewer != expected_owner:
            raise Problem("GitHub account changed during sign-in.")
        item = _repository(_object(data.get("repository")), viewer)
    else:
        raise Problem("Unknown source.")
    if item is None:
        raise Problem("The original collection is no longer available.")
    return item


def verify(api: Remote, choice: Source, *, expected_owner=None) -> str:
    """Re-fetch the reviewed name, identity and access, without reading any contents."""
    if not isinstance(choice, Source):
        raise Problem("Invalid collection choice.")
    identifier = choice.label if choice.service == "github" else choice.identifier
    if current(choice.service, api, identifier, expected_owner=expected_owner) != choice:
        raise Problem("The collection or access changed. Review the selection again.")
    return choice.identifier

"""Read a complete, bounded snapshot of direct file metadata in one Drive folder."""

from datetime import datetime
import re

from .client import Problem, Remote, Revoked
from .sources import FOLDER, SHORTCUT, Row, _records, _text


_EXCLUDED = (FOLDER, SHORTCUT, "application/vnd.google-apps.drive-sdk")
_LIMIT = 100
_MAX_PAGES = 10


def _identifier(value):
    if (not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", value)
            or value.lower() in ("root", "appdatafolder")):
        raise Problem("Use an explicit Google Drive ID.")
    return value


def verify(api, identifier):
    identifier = _identifier(identifier)
    data = api.get("/drive/v3/files/" + identifier, supportsAllDrives="true",
                   fields="id,mimeType,trashed,version,driveId,capabilities(canListChildren)")
    if isinstance(data, dict) and isinstance(data.get("capabilities"), dict) and (
            data["capabilities"].get("canListChildren") is False or data.get("trashed") is True):
        raise Revoked("Drive folder access was lost.")
    if (not isinstance(data, dict) or "error" in data or data.get("id") != identifier
            or data.get("mimeType") != FOLDER or data.get("trashed") is not False
            or not isinstance(data.get("capabilities"), dict)
            or data["capabilities"].get("canListChildren") is not True):
        raise Problem("Cannot list the selected Drive folder.")
    version = data.get("version")
    if not isinstance(version, str) or not re.fullmatch("[0-9]{1,19}", version):
        raise Problem("Missing or invalid Drive folder version.")
    drive = _identifier(data["driveId"]) if "driveId" in data else None
    return version, drive


def _file(item, parent):
    identifier = _identifier(item.get("id"))
    mime = _text(item.get("mimeType"), 256)
    if (identifier == parent or item.get("parents") != [parent] or item.get("trashed") is not False
            or mime.lower() in _EXCLUDED or not re.fullmatch(r"[^\s/;]+/[^\s/;]+", mime)):
        raise Problem("Unexpected file in Drive folder.")
    changed = _text(item.get("modifiedTime"), 50)
    match = re.fullmatch(r"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})"
                         r"(?:\.([0-9]{1,6}))?(Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])", changed)
    if not match:
        raise Problem("Invalid Drive modification time.")
    # Python 3.10 needs a three- or six-digit fraction and a numeric offset.
    moment, fraction, offset = match.groups("")
    try:
        modified = datetime.fromisoformat(moment + "." + fraction.ljust(6, "0") + offset.replace("Z", "+00:00"))
    except ValueError:
        raise Problem("Invalid Drive modification time.") from None
    title = _text("Drive · " + _text(item.get("name")))
    return Row(identifier, title, changed=changed), modified


def collect(api: Remote, identifier: str, now: datetime, days: int) -> tuple[Row, ...]:
    """Collect all visible files. Calendar windows do not apply to Drive."""
    identifier = _identifier(identifier)
    initial = verify(api, identifier)
    _, drive = initial
    query = f"'{identifier}' in parents and trashed = false"
    query += "".join(f" and mimeType != '{mime}'" for mime in _EXCLUDED)
    params = dict(q=query, spaces="drive", corpora="user", pageSize=_LIMIT, supportsAllDrives="true",
                  orderBy="modifiedTime desc",
                  fields="nextPageToken,incompleteSearch,files(id,name,mimeType,parents,trashed,modifiedTime)")
    if drive:
        params.update(corpora="drive", driveId=drive, includeItemsFromAllDrives="true")

    rows = {}
    seen_tokens = set()
    previous = None
    for _ in range(_MAX_PAGES):
        data = api.get("/drive/v3/files", **params)
        # A missing list must never look like an authoritative deletion of all files.
        if (not isinstance(data, dict) or "error" in data or "files" not in data
                or data.get("incompleteSearch") is not False):
            raise Problem("Incomplete Drive search.")
        for item in _records(data, "files", _LIMIT):
            row, modified = _file(item, identifier)
            if row.identifier in rows or (previous is not None and modified > previous):
                raise Problem("Drive listing changed during pagination.")
            if len(rows) >= _LIMIT:
                raise Problem("Choose a Drive folder with at most 100 direct files.")
            previous = modified
            rows[row.identifier] = row
        if "nextPageToken" not in data:
            if verify(api, identifier) != initial:
                raise Problem("Drive folder changed during sync.")
            # Provider order is unspecified for ties in modifiedTime.
            return tuple(rows[key] for key in sorted(rows))
        token = _text(data["nextPageToken"], 4096)
        if token in seen_tokens:
            raise Problem("Repeated Drive page token.")
        seen_tokens.add(token)
        params["pageToken"] = token
    raise Problem("Too many Drive pages for a complete snapshot.")

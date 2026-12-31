"""Read-only, bounded selections with stable, provider-defined identities."""

from dataclasses import dataclass
from datetime import date, datetime, timedelta
import re
import unicodedata
from urllib.parse import quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .client import Problem


@dataclass(frozen=True)
class Source:
    service: str
    identifier: str
    label: str
    zone: str = ""


@dataclass(frozen=True)
class Row:
    identifier: str
    title: str
    start: int = 0
    end: int = 0
    changed: str = ""


@dataclass(frozen=True)
class Preview:
    source: Source
    rows: tuple
    more: bool


def _text(value, maximum=180):
    # Reject terminal control sequences, line separators and bidi overrides.
    if (not isinstance(value, str) or not value.strip() or len(value) > maximum
            or any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in value)):
        raise Problem("A source returned an invalid or overly long label.")
    return value


def _records(data, name, maximum):
    if not isinstance(data, dict):
        raise Problem("Malformed source response.")
    rows = data.get(name, [])
    if not isinstance(rows, list) or len(rows) > maximum or not all(isinstance(row, dict) for row in rows):
        raise Problem("Malformed source list.")
    return rows


def _zone(key):
    if not re.fullmatch(r"[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)*", key):
        raise Problem("Invalid calendar time zone.")
    try:
        return ZoneInfo(key)
    except (ValueError, ZoneInfoNotFoundError):
        raise Problem("Calendar zone unavailable. Check your system time zone database.") from None


def calendar_sources(api):
    data = api.get("/calendar/v3/users/me/calendarList", minAccessRole="owner", maxResults=250,
                   fields="nextPageToken,items(id,summary,timeZone,accessRole)")
    calendars = []
    for row in _records(data, "items", 250):
        if row.get("accessRole") == "owner":
            calendars.append(Source("calendar", _text(row.get("id"), 512), _text(row.get("summary"), 256),
                                    _text(row.get("timeZone"), 80)))
    if len({s.identifier for s in calendars}) != len(calendars):
        raise Problem("Duplicate calendar identifiers.")
    return calendars


def timestamp(raw):
    if not isinstance(raw, str) or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})", raw):
        raise Problem("Use an ISO date and time with a UTC offset.")
    try:
        stamp = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return int(stamp.timestamp() * 1000)
    except (ValueError, OverflowError, OSError):
        raise Problem("Invalid date or time.") from None


def _boundary(value, zone):
    if isinstance(value, dict) and "dateTime" in value and "date" not in value:
        return timestamp(value["dateTime"]), False
    if isinstance(value, dict) and "date" in value and "dateTime" not in value:
        try:
            day = date.fromisoformat(value["date"])
            return int(datetime(day.year, day.month, day.day, tzinfo=zone).timestamp() * 1000), True
        except (ValueError, OverflowError, OSError, TypeError):
            pass
    raise Problem("Invalid event boundary.")


def _events(api, source, now, days):
    zone = _zone(source.zone)
    until = now + timedelta(days=days)
    data = api.get("/calendar/v3/calendars/" + quote(source.identifier, safe="") + "/events",
                   timeMin=now.isoformat(), timeMax=until.isoformat(), singleEvents="true", showDeleted="false",
                   orderBy="startTime", maxResults=100, fields="nextPageToken,items(id,status,summary,start,end)")
    rows = []
    for event in _records(data, "items", 100):
        if event.get("status") == "cancelled":
            continue
        if event.get("status") not in ("confirmed", "tentative"):
            raise Problem("Unexpected event status.")
        start, day = _boundary(event.get("start"), zone)
        end, day_end = _boundary(event.get("end"), zone)
        if day != day_end or not 0 <= start < end < 10**14:
            raise Problem("Invalid event interval.")
        if end > now.timestamp() * 1000 and start < until.timestamp() * 1000:
            title = _text(event.get("summary", "Untitled event"))
            if event["status"] == "tentative":
                title = _text("Tentative · " + title)
            rows.append(Row(_text(event.get("id"), 1024), title, start, end))
    return rows, bool(data.get("nextPageToken"))


FOLDER = "application/vnd.google-apps.folder"
SHORTCUT = "application/vnd.google-apps.shortcut"


def drive_source(api, folder):
    if not re.fullmatch("[A-Za-z0-9_-]{1,256}", folder):
        raise Problem("Supply a Google Drive folder ID.")
    item = api.get("/drive/v3/files/" + folder, fields="id,name,mimeType,trashed")
    identifier = _text(item.get("id"), 256)
    if (not re.fullmatch("[A-Za-z0-9_-]+", identifier) or folder not in ("root", identifier)
            or item.get("mimeType") != FOLDER or item.get("trashed") is not False):
        raise Problem("Expected the selected live folder.")
    return Source("drive", identifier, _text(item.get("name"), 256))


def _files(api, source):
    query = (f"'{source.identifier}' in parents and trashed = false "
             f"and mimeType != '{FOLDER}' and mimeType != '{SHORTCUT}'")
    data = api.get("/drive/v3/files", q=query, spaces="drive", pageSize=20, orderBy="modifiedTime desc",
                   fields="nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime)")
    if data.get("incompleteSearch"):
        raise Problem("Incomplete Drive search.")
    rows = []
    for record in _records(data, "files", 20):
        if record.get("mimeType") in (FOLDER, SHORTCUT):
            continue
        rows.append(Row(_text(record.get("id"), 512), _text("Drive · " + _text(record.get("name"))),
                        changed=_text(record.get("modifiedTime"), 50)))
    return rows, bool(data.get("nextPageToken"))


REPOSITORY = """query Source($owner:String!, $name:String!) {
  repository(owner:$owner, name:$name) { id nameWithOwner }
}"""

ISSUES = """query Issues($id:ID!) {
  node(id:$id) {
    ... on Repository {
      id nameWithOwner
      issues(first:20, states:[OPEN], orderBy:{field:UPDATED_AT,direction:DESC}) {
        nodes { id title number updatedAt }
        pageInfo { hasNextPage }
      }
    }
  }
}"""


def github_source(api, repository):
    if not re.fullmatch("[A-Za-z0-9-]{1,39}/[A-Za-z0-9_.-]{1,100}", repository):
        raise Problem("Supply a GitHub owner/repository.")
    owner, name = repository.split("/")
    item = api.query(REPOSITORY, {"owner": owner, "name": name}).get("repository")
    if not isinstance(item, dict) or _text(item.get("nameWithOwner")).lower() != repository.lower():
        raise Problem("Repository unavailable or renamed.")
    return Source("github", _text(item.get("id"), 256), item["nameWithOwner"])


def _issues(api, source):
    node = api.query(ISSUES, {"id": source.identifier}).get("node")
    if (not isinstance(node, dict) or node.get("nameWithOwner") != source.label
            or node.get("id") != source.identifier):
        raise Problem("Repository changed.")
    issues = node.get("issues")
    rows = []
    for item in _records(issues, "nodes", 20):
        number = item.get("number")
        if type(number) is not int or number < 1:
            raise Problem("Invalid issue number.")
        title = _text(f"GitHub #{number} · " + _text(item.get("title")))
        rows.append(Row(_text(item.get("id"), 256), title, changed=_text(item.get("updatedAt"), 50)))
    page = issues.get("pageInfo")
    if not isinstance(page, dict) or type(page.get("hasNextPage")) is not bool:
        raise Problem("Incomplete GitHub data.")
    return rows, page["hasNextPage"]


def load(api, source, now, days):
    if source.service == "calendar":
        rows, more = _events(api, source, now, days)
    elif source.service == "drive":
        rows, more = _files(api, source)
    elif source.service == "github":
        rows, more = _issues(api, source)
    else:
        raise Problem("Unknown source.")
    if len({row.identifier for row in rows}) != len(rows):
        raise Problem("Duplicate source items.")
    return Preview(source, tuple(rows), more)


def recheck(api, preview, now, days):
    source = preview.source
    if source.service == "calendar":
        current = source if source in calendar_sources(api) else None
    elif source.service == "drive":
        current = drive_source(api, source.identifier)
    else:
        current = github_source(api, source.label)
    if current != source or load(api, source, now, days) != preview:
        raise Problem("The source changed. Review a new preview.")

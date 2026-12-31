"""Read one complete rolling window of a specifically approved Google Calendar."""

from datetime import datetime, timedelta, timezone
import re
from urllib.parse import quote

from .client import Problem, Remote, Revoked
from .sources import Row, _boundary, _records, _text, _zone, timestamp


_MAX_PAGES = 10
_MAX_ROWS = 100
_FIELDS = "accessRole,timeZone,updated,nextPageToken,nextSyncToken,items(id,status,summary,start,end)"


def verify(api, identifier):
    if (not re.fullmatch(r"[A-Za-z0-9_@.+#~-]+", _text(identifier, 512))
            or identifier.lower() in ("primary", ".") or ".." in identifier):
        raise Problem("Use an explicit Google Calendar ID.")
    encoded = quote(identifier, safe="")
    entry = api.get("/calendar/v3/users/me/calendarList/" + encoded, fields="id,accessRole,timeZone,deleted")
    if isinstance(entry, dict) and (entry.get("deleted") is True
                                   or entry.get("accessRole") in ("reader", "writer", "freeBusyReader")):
        raise Revoked("Calendar owner access is required.")
    if (not isinstance(entry, dict) or entry.get("id") != identifier or entry.get("accessRole") != "owner"
            or entry.get("deleted", False) is not False):
        raise Problem("Calendar unavailable or access changed.")
    return _zone(_text(entry.get("timeZone"), 80))


def _check_offset(value):
    # datetime.fromisoformat normalizes invalid minute offsets such as +00:75.
    if not re.search(r"(Z|[+-][0-9]{2}:[0-5][0-9])$", _text(value, 40)):
        raise Problem("Invalid calendar offset.")


def _event_time(value, zone):
    # date.fromisoformat also accepts compact and week dates on newer Python.
    if isinstance(value, dict) and "date" in value:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", _text(value["date"], 10)):
            raise Problem("Invalid calendar date.")
    if isinstance(value, dict) and "dateTime" in value:
        _check_offset(value["dateTime"])
    return _boundary(value, zone)


def _row(event, identifier, zone, lower, upper):
    if event.get("status") not in ("confirmed", "tentative"):
        raise Problem("Unexpected event status.")
    start, all_day = _event_time(event.get("start"), zone)
    end, end_day = _event_time(event.get("end"), zone)
    if all_day != end_day or not 0 <= start < end < 10**14 or end <= lower or start >= upper:
        raise Problem("Unexpected calendar interval.")
    title = _text(event.get("summary", "Untitled event"))
    if event["status"] == "tentative":
        title = _text("Tentative · " + title)
    return Row(identifier, title, start, end)


def collect(api: Remote, identifier: str, now: datetime, days: int) -> tuple[Row, ...]:
    """Fail the whole read on incomplete, inconsistent or oversized results."""
    if (type(days) is not int or not 1 <= days <= 90
            or not isinstance(now, datetime) or now.utcoffset() is None):
        raise Problem("Invalid calendar window.")
    # Google ignores fractional seconds on these bounds.
    try:
        start = now.astimezone(timezone.utc).replace(microsecond=0)
        until = start + timedelta(days=days)
    except (ValueError, OverflowError):
        raise Problem("Invalid calendar window.") from None
    lower, upper = int(start.timestamp()) * 1000, int(until.timestamp()) * 1000
    zone = verify(api, identifier)
    encoded = quote(identifier, safe="")
    path = "/calendar/v3/calendars/" + encoded + "/events"
    params = dict(timeMin=start.isoformat(), timeMax=until.isoformat(), singleEvents="true",
                  showDeleted="false", orderBy="startTime", maxResults=_MAX_ROWS, fields=_FIELDS)
    rows = []
    ids, tokens = set(), set()
    revision = None
    for _ in range(_MAX_PAGES):
        page = api.get(path, **params)
        if (not isinstance(page, dict) or "items" not in page or page.get("accessRole") != "owner"
                or page.get("timeZone") != zone.key):
            raise Problem("Calendar changed or response incomplete.")
        updated = page.get("updated")
        _check_offset(updated)
        timestamp(updated)
        if revision is not None and revision != updated:
            raise Problem("Calendar changed during paging.")
        revision = updated
        for event in _records(page, "items", _MAX_ROWS):
            key = _text(event.get("id"), 1024)
            if key in ids:
                raise Problem("Duplicate calendar event.")
            ids.add(key)
            if event.get("status") == "cancelled":
                continue
            row = _row(event, key, zone, lower, upper)
            if rows and rows[-1].start > row.start:
                raise Problem("Unexpected calendar order.")
            rows.append(row)
            if len(rows) > _MAX_ROWS:
                raise Problem("More than 100 events. Shorten the calendar window.")

        # Google supplies exactly one continuation or completion marker. We
        # never persist or reuse sync tokens with a moving timeMin/timeMax.
        if ("nextPageToken" in page) == ("nextSyncToken" in page):
            raise Problem("Incomplete calendar page.")
        if "nextSyncToken" in page:
            _text(page["nextSyncToken"], 4096)
            return tuple(sorted(rows, key=lambda row: (row.start, row.identifier)))
        token = _text(page["nextPageToken"], 4096)
        if token in tokens:
            raise Problem("Repeated calendar page.")
        tokens.add(token)
        params["pageToken"] = token
    raise Problem("Too many calendar pages. Shorten the calendar window.")

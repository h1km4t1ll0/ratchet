"""Preview one interactive snapshot or explicitly manage a persistent source."""

import argparse
from datetime import datetime, timezone
import getpass
import hashlib
import json
import re
import sys
import warnings

from .client import Agenda, Problem, Remote
from .sources import calendar_sources, drive_source, github_source, load, recheck, timestamp


def options(argv=None):
    parser = argparse.ArgumentParser(prog='./ratchet personal', allow_abbrev=False,
                                     description="Review sources and optionally replace the manual Hex calendar.",
                                     epilog="For ongoing read-only sync, see ./ratchet personal sync --help.")
    parser.add_argument("--calendar", action="store_true", help="choose an owned Google Calendar")
    parser.add_argument("--days", type=int, default=14, help="Google Calendar window in days (1 to 90)")
    parser.add_argument("--drive", metavar="FOLDER_ID", help="inspect direct file metadata in a Drive folder")
    parser.add_argument("--github", metavar="OWNER/REPO", help="inspect open issue titles in one GitHub repository")
    parser.add_argument("--save", action="store_true", help="offer to replace the manual Hex calendar snapshot")
    parser.add_argument("--username")
    parser.add_argument("--tenant")
    parser.add_argument("--port", type=int, default=7341, help="Ratchet port on 127.0.0.1")
    args = parser.parse_args(argv)
    if not (args.calendar or args.drive or args.github) or not 1 <= args.days <= 90:
        parser.error("Choose at least one source and a window from 1 to 90 days.")
    if args.save and not (args.username and args.tenant):
        parser.error("Saving requires an explicit --tenant and --username.")
    return args


def _utc(stamp):
    return datetime.fromtimestamp(stamp / 1000, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _choose(api, service, args, ask, show):
    if service == "calendar":
        calendars = calendar_sources(api)
        for i, source in enumerate(calendars, 1):
            show(f"{i}. {source.label} ({source.identifier}, {source.zone})")
        if not calendars:
            show("No owned calendars found.")
            return None
        answer = ask(f"Type READ and a number to preview {args.days} days of events, or press Enter to skip. ")
        selected = next((source for i, source in enumerate(calendars, 1) if answer == f"READ {i}"), None)
        if answer and selected is None:
            raise Problem("Invalid calendar selection.")
        return selected
    if service == "drive":
        source = drive_source(api, args.drive)
        prompt = "the first 20 file names and modification times"
    else:
        source = github_source(api, args.github)
        prompt = "the first 20 open issue titles and update times"
    show(f"{service} · {source.label} ({source.identifier})")
    answer = ask(f"Type READ to preview {prompt}, or press Enter to skip. ")
    if answer and answer != "READ":
        raise Problem("Source approval cancelled.")
    return source if answer else None


def _selection(size, ask):
    answer = ask("Enter row numbers separated by spaces or type ALL for the displayed page. Press Enter to skip. ")
    if answer == "ALL":
        return list(range(size))
    if not answer:
        return []
    parts = answer.split()
    if (not parts or len(set(parts)) != len(parts)
            or any(not re.fullmatch("[1-9][0-9]{0,2}", part) or int(part) > size for part in parts)):
        raise Problem("Invalid or repeated selection.")
    return [int(part) - 1 for part in parts]


def _event(source, row, ask, now):
    start, end = row.start, row.end
    if source.service != "calendar":
        start = timestamp(ask(f"15-minute reminder for {row.title} (e.g. 2027-01-21T10:00+05:00) "))
        if not now.timestamp() * 1000 < start < 10**14 - 900000:
            raise Problem("Choose a future reminder time.")
        end = start + 900000
    # Stable origins preserve existing done/dismissed state on repeat imports.
    material = [source.service, source.identifier, row.identifier]
    if source.service != "calendar":
        material.append(start)
    identifier = hashlib.sha256(json.dumps(material).encode()).hexdigest()[:32]
    return dict(id=identifier, title=row.title, start=start, end=end)


def run(args, ask=input, secret=getpass.getpass, show=print, now=None):
    account = Agenda(args.port, args.tenant, args.username) if args.save else None
    clock = now or datetime.now(timezone.utc).replace(microsecond=0)
    events, previews = [], []
    for service in ("calendar", "drive", "github"):
        if not getattr(args, service):
            continue
        api = Remote(service, secret(f"Read-only {service} access token: "))
        source = _choose(api, service, args, ask, show)
        if not source:
            continue
        snapshot = load(api, source, clock, args.days)
        show(f"{service} · {source.label} · Showing {len(snapshot.rows)}")
        for i, row in enumerate(snapshot.rows, 1):
            when = f"{_utc(row.start)} to {_utc(row.end)}" if row.end else f"Updated {row.changed}"
            show(f"{i}. {when} · {row.title}")
        if snapshot.more:
            show("The provider has more items. Only the displayed page is available for this preview.")
        if account and snapshot.rows:
            selected = _selection(len(snapshot.rows), ask)
            if selected:
                previews.append((api, snapshot, len(selected)))
            for index in selected:
                events.append(_event(source, snapshot.rows[index], ask, clock))
    if not events:
        show("Preview finished. No changes.")
        return
    if len(events) > 100:
        raise Problem("Select up to 100 entries.")
    show(f"Destination · {args.tenant}/{args.username} on 127.0.0.1:{args.port}")
    try:
        account.login(secret("Local Ratchet password: "))
        before = account.read()
        show(f"This replaces the manual calendar snapshot ({before['calendar']} events). Synced sources stay separate. All times are UTC.")
        for event in events:
            show(f"{_utc(event['start'])} to {_utc(event['end'])} · {event['title']}")
        for _, snapshot, count in previews:
            source = snapshot.source
            warning = " Later pages are excluded." if snapshot.more else ""
            show(f"{source.service} · {source.label} · Selected {count} of {len(snapshot.rows)} shown.{warning}")
        challenge = f"REPLACE {before['calendar']} WITH {len(events)}"
        if ask(f"Type {challenge} to replace the manual calendar snapshot. Anything else cancels. ") != challenge:
            show("Cancelled. No changes.")
            return
        for api, snapshot, _ in previews:
            recheck(api, snapshot, clock, args.days)
        current = now or datetime.now(timezone.utc)
        if any(event["end"] <= current.timestamp() * 1000 for event in events):
            raise Problem("An entry expired. Review a new preview.")
        account.replace(before, events)
        show(f"Verified the calendar replacement with {len(events)} entries.")
    finally:
        try:
            account.logout()
        except Problem:
            show("Local logout unconfirmed. Revoke the session in Ratchet.")


def main():
    if sys.argv[1:2] == ["sync"]:
        from .sync import main as sync_main
        return sync_main(sys.argv[2:])
    args = options()
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        print("Use a private interactive terminal.", file=sys.stderr)
        return 1
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            run(args)
    except Problem as error:
        print(str(error), file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError, OSError, getpass.GetPassWarning):
        print("Interrupted. If saving had started, verify the snapshot in Hex.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

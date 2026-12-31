"""One private grant per directory. The supervisor may restart run, never enable."""

import argparse
import json
import re
import sys
import time

from .client import Problem
from .connect_store import check_grant, connection, credential
from .sync_api import config, digest, health, session
from .sync_poll import grant, identify, state, worker
from .sync_store import Store


class _Parser(argparse.ArgumentParser):
    def error(self, message):
        # A mistyped credential flag must not be echoed into supervisor logs.
        super().error("Use an action and the absolute private directory. See --help.")


def enable(store):
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise Problem("Use a private interactive terminal to enable sync.")
    with store.lock("worker.lock"), store.lock("control.lock"):
        cfg = config(store.read("config.json"))
        prior = grant(store)
        if prior and prior["config"] != cfg:
            raise Problem("Remove the old grant before changing this directory's configuration.")
        print(f"Source {cfg['service']} · {cfg['identifier']}")
        print(f"Destination {cfg['tenant']}/{cfg['username']} · 127.0.0.1:{cfg['port']}")
        if input("Type READ to verify this source and both accounts. ") != "READ":
            print("Cancelled.")
            return 0
        check_grant(store, prior)
        bound = connection(store, cfg)
        credentials = credential(store, cfg, "provider")
        _, subject, identity, source = identify(cfg, credentials, expected=bound["account"] if bound else None,
                                                review=True, connected=bool(bound))
        if bound and bound["source"] != source:
            raise Problem("The connected source changed. Connect again.")
        if prior and prior["source"] != source:
            raise Problem("Account or source changed. Use a separate directory or remove the old grant.")
        with session(store, cfg) as local:
            scope = source, cfg["service"]
            before = local.sync("status", *scope)
            print(f"Provider account ID {subject} · source ID {identity}")
            window = f" in the next {cfg['days']} days" if cfg["service"] == "calendar" else ""
            print(f"Every {cfg['interval']} seconds, sync up to 100 titles and times{window} to your private agenda.")
            print(f"Mirror additions, edits and deletions for this source only. Stored items {before['count']}.")
            print("This replaces any earlier worker consent for this account and source.")
            if input("Type ENABLE to grant ongoing access. ") != "ENABLE":
                print("Cancelled.")
                return 0
            if (config(store.read("config.json")) != cfg or connection(store, cfg) != bound
                    or credential(store, cfg, "provider") != credentials or grant(store) != prior):
                raise Problem("Configuration or credentials changed during approval.")
            # A crash or lost response leaves a disabled, identifiable record.
            # Only a fresh interactive enable may publish a runnable grant.
            pending = dict(config=cfg, source=source, account=digest(cfg["service"], subject),
                           consent=None, running=False)
            if bound:
                pending["binding"] = bound["binding"]
            store.write("grant.json", pending)
            after = local.sync("enable", *scope, version=before["version"])
            if before["consent"] == after["consent"]:
                raise Problem("Consent was not renewed.")
            store.delete("state.json")
            store.write("grant.json", dict(pending, consent=after["consent"], running=True))
    print("Consent recorded. Use run for ongoing sync or once for one verified scan.")
    return 0


def _recovery(record):
    if "binding" not in record:
        return 'Verify credentials, then review ./ratchet personal sync enable "$store".'
    first = 'Run ./ratchet personal sync stop "$store" first. ' if record["running"] else ""
    return (first + 'If access expired, run ./ratchet personal sync reconnect "$store". '
            'Review ./ratchet personal sync enable "$store" separately to resume.')


def _worker_status(record, saved, result):
    matches = record["consent"] is not None and record["consent"] == result["consent"]
    report = dict(server="enabled" if result["enabled"] else "off", matches=matches)
    if not matches:
        return dict(report, worker="mismatch" if result["consent"] else "off")

    report.update(stored=result["count"], checked=result["checked"])
    evidence = health(result.get("health"))
    if evidence:
        report["health"] = evidence
    # Blocked receipts also deny legacy workers permission to scan.
    if evidence and evidence["status"] == "blocked":
        report["worker"] = "blocked"
    elif not record["running"] or not result["enabled"]:
        report["worker"] = "off"
    elif not evidence:
        report["worker"] = "unknown"
    else:
        now = int(time.time() * 1000)
        report["worker"] = "overdue" if now > evidence["next"] else "recent"
        if now < evidence["seen"]:
            report["worker"] = "unknown"

    if report["worker"] == "blocked" or saved["result"] == "suspended":
        report["recovery"] = _recovery(record)
    return report


def _check_status(store, record, saved):
    store.location()
    check_grant(store, record)
    if (config(store.read("config.json")) != record["config"]
            or state(store, record) != saved or grant(store) != record):
        raise Problem("Sync changed. Check status again.")


def status(store):
    record = grant(store)
    if record is None:
        print(json.dumps({"local": "unconfigured"}))
        return 0
    cfg = record["config"]
    saved = state(store, record)
    report = {"local": "enabled" if record["running"] else "off", "service": cfg["service"],
              "hint": record["source"][:8], **saved}
    if not record["running"]:
        report["next"] = None
    try:
        _check_status(store, record, saved)
        with session(store, cfg) as local:
            result = local.sync("status", record["source"], cfg["service"])
        report.update(_worker_status(record, saved, result))
    except Problem:
        report.update(server="unconfirmed", worker="unconfirmed")
        if saved["result"] == "suspended" and not record["running"]:
            report["recovery"] = "Check your local server and login first. " + _recovery(record)
    # Keep stop available during network I/O. Discard a superseded snapshot,
    # including local hints, even when the server could not be contacted.
    try:
        _check_status(store, record, saved)
    except Problem:
        report = dict(local="unconfirmed", server="unconfirmed", worker="unconfirmed")
    print(json.dumps(report))
    return 1 if report["server"] == "unconfirmed" else 0


def revoke(store, action):
    with store.lock("control.lock"):
        record = grant(store)
        if record is None:
            print("No local grant.")
            return 0
        cfg = record["config"]
        scope = record["source"], cfg["service"]
        store.write("grant.json", {**record, "running": False})
        try:
            check_grant(store, record)
            with session(store, cfg) as local:
                before = local.sync("status", *scope)
                consent = before["consent"]
                if consent and consent != record["consent"]:
                    raise Problem("A different consent is active. Verify it and enable again before managing it.")
                if consent:
                    local.sync(action, *scope, consent=consent)
        except Problem:
            print("Local sync is off. Server change unconfirmed. Verify access and consent before retrying.",
                  file=sys.stderr)
            return 1
        if action == "remove":
            store.delete("state.json")
            store.delete("grant.json")
            print("Source and mirrored items removed. Private credential and configuration files remain.")
        else:
            print("Sync stopped. Stored items retained.")
    return 0


def _arguments(argv):
    program = "./ratchet personal sync"
    if argv and argv[0] == "background":
        parser = _Parser(prog=program + " background", allow_abbrev=False,
                         description="Manage a macOS login job for an approved source. "
                                     "Stopping or removing the job preserves sync consent.",
                         epilog="After a successful scan, use preview to inspect the job. "
                                "Install and stop require confirmation in a private terminal.")
        parser.set_defaults(action="background")
        parser.add_argument("operation", choices=("preview", "install", "status", "stop", "remove"))
        parser.add_argument("directory", metavar="DIRECTORY", help="absolute private source directory")
        return parser.parse_args(argv[1:])

    parser = _Parser(prog=program, allow_abbrev=False,
                     description="Manage one private, read-only account source.",
                     epilog="For macOS login jobs, see ./ratchet personal sync background --help.")
    parser.add_argument("action", choices=("connect", "reconnect", "setup", "enable", "once", "run", "status",
                                           "stop", "remove", "forget", "launchd", "locate"))
    parser.add_argument("directory", nargs="?", metavar="SOURCE_OR_DIRECTORY",
                        help="connect [calendar|drive|github] opens browser sign-in. "
                             "reconnect refreshes a stopped browser connection without enabling sync. "
                             "locate HINT finds the local status command offline. "
                             "Use setup alone or give the absolute private directory for other actions.")
    # Only the managed job uses this exact invocation. Keep it out of public help.
    if argv and argv[0] == "supervised":
        if len(argv) != 3 or not argv[1].startswith("/") or not re.fullmatch("[0-9a-f]{32}", argv[2]):
            parser.error("Invalid login job invocation.")
        return argparse.Namespace(action="supervised", directory=argv[1], instance=argv[2])
    args = parser.parse_args(argv)
    if args.action == "connect":
        if args.directory not in (None, "calendar", "drive", "github"):
            parser.error("Choose calendar, drive or github.")
    elif args.action != "locate" and (args.action == "setup") != (args.directory is None):
        parser.error("Use setup alone. All other actions require a private directory.")
    return args


def main(argv):
    args = _arguments(argv)
    try:
        if args.action == "locate":
            from .sync_locate import locate
            return locate(args.directory)
        if args.action == "connect":
            from .connect import connect
            return connect(args.directory, enable)
        if args.action == "setup":
            from .sync_setup import setup
            return setup()
        with Store(args.directory) as store:
            if args.action in ("background", "supervised"):
                from . import sync_background
                if args.action == "supervised":
                    return sync_background.supervised(store, args.instance)
                return sync_background.manage(store, args.operation)
            if args.action == "reconnect":
                from .sync_reconnect import reconnect
                return reconnect(store)
            if args.action == "forget":
                from .connect_store import forget
                return forget(store)
            if args.action == "launchd":
                from .sync_setup import launch_agent
                return launch_agent(args.directory, grant(store))
            if args.action == "enable":
                return enable(store)
            if args.action in ("once", "run"):
                once = args.action == "once"
                result = worker(store, once)
                if once and not result and sys.platform == "darwin" and sys.stdout.isatty():
                    print('For optional startup at login, review ./ratchet personal sync background preview "$store".')
                return result
            if args.action == "status":
                return status(store)
            return revoke(store, args.action)
    except Problem as error:
        if args.action == "supervised":
            # Never restart a login job whose private directory disappeared.
            return 0
        print(str(error), file=sys.stderr)
    except (KeyboardInterrupt, EOFError):
        print("Interrupted. Check status before continuing.", file=sys.stderr)
    except Exception:
        # A supervisor must never receive local paths, response fragments or a traceback.
        print("Sync failed. Verify the private directory and account settings.", file=sys.stderr)
    return 1

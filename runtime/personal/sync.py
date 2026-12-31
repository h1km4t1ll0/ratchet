"""One private grant per directory. The supervisor may restart run, never enable."""

import argparse
import json
import sys

from .client import Problem
from .sync_api import config, digest, session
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
        credentials = store.read("provider.json")
        _, subject, identity, source = identify(cfg, credentials)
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
            if (config(store.read("config.json")) != cfg or store.read("provider.json") != credentials
                    or grant(store) != prior):
                raise Problem("Configuration or credentials changed during approval.")
            # A crash or lost response leaves a disabled, identifiable record.
            # Only a fresh interactive enable may publish a runnable grant.
            pending = dict(config=cfg, source=source, account=digest(cfg["service"], subject),
                           consent=None, running=False)
            store.write("grant.json", pending)
            after = local.sync("enable", *scope, version=before["version"])
            if before["consent"] == after["consent"]:
                raise Problem("Consent was not renewed.")
            store.delete("state.json")
            store.write("grant.json", dict(pending, consent=after["consent"], running=True))
    print("Consent recorded. Use run for ongoing sync or once for one verified scan.")
    return 0


def status(store):
    record = grant(store)
    if record is None:
        print(json.dumps({"local": "unconfigured"}))
        return 0
    cfg = record["config"]
    report = {"local": "enabled" if record["running"] else "off", "service": cfg["service"],
              "hint": record["source"][:8],
              **state(store, record)}
    if not record["running"]:
        report["next"] = None
    try:
        with session(store, cfg) as local:
            result = local.sync("status", record["source"], cfg["service"])
        match = record["consent"] is not None and record["consent"] == result["consent"]
        report.update(server="enabled" if result["enabled"] else "off", matches=match,
                      stored=result["count"], checked=result["checked"])
    except Problem:
        print(json.dumps({**report, "server": "unconfirmed"}))
        return 1
    print(json.dumps(report))
    return 0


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


def main(argv):
    parser = _Parser(prog="./ratchet personal sync", allow_abbrev=False,
                                     description="Manage one private, read-only account source.")
    parser.add_argument("action", choices=("setup", "enable", "once", "run", "status", "stop", "remove", "launchd"))
    parser.add_argument("directory", nargs="?", help="absolute path of the private source directory (omit for setup)")
    args = parser.parse_args(argv)
    if (args.action == "setup") != (args.directory is None):
        parser.error("Use setup alone. All other actions require a private directory.")
    try:
        if args.action == "setup":
            from .sync_setup import setup
            return setup()
        with Store(args.directory) as store:
            if args.action == "launchd":
                from .sync_setup import launch_agent
                return launch_agent(args.directory, grant(store))
            if args.action == "enable":
                return enable(store)
            if args.action in ("once", "run"):
                return worker(store, args.action == "once")
            if args.action == "status":
                return status(store)
            return revoke(store, args.action)
    except Problem as error:
        print(str(error), file=sys.stderr)
    except (KeyboardInterrupt, EOFError):
        print("Interrupted. Check status before continuing.", file=sys.stderr)
    except Exception:
        # A supervisor must never receive local paths, response fragments or a traceback.
        print("Sync failed. Verify the private directory and account settings.", file=sys.stderr)
    return 1

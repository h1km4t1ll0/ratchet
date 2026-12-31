"""Replace credentials for a stopped browser connection without approving a sync."""

import sys

from . import connect, connect_sources, connect_store
from .client import Problem
from .sync_api import authenticated, config, digest
from .sync_poll import grant


def _check(store, cfg, bound, prior):
    if (config(store.read("config.json")) != cfg or grant(store) != prior
            or connect_store.connection(store, cfg) != bound):
        raise Problem("The local connection changed during review.")


def reconnect(store):
    if not all(stream.isatty() for stream in (sys.stdin, sys.stdout, sys.stderr)):
        raise Problem("Use a private interactive terminal to reconnect an account.")
    with store.lock("worker.lock"), store.lock("control.lock"):
        cfg = config(store.read("config.json"))
        bound = connect_store.connection(store, cfg)
        if bound is None:
            raise Problem("Only accounts saved by browser sign-in can reconnect. Review manual setup separately.")
        prior = grant(store)
        connect_store.check_grant(store, prior)
        if prior and (prior["config"] != cfg or prior["consent"] is None):
            raise Problem("Incomplete or changed grant. Review sync status and server consent first.")
        if prior and prior["running"]:
            raise Problem("Stop local sync before reconnecting.")

        service = cfg["service"]
        title, access = connect._PROVIDERS[service]
        target = f"{cfg['tenant']}/{cfg['username']} on 127.0.0.1:{cfg['port']}"
        print(f"Reconnect {title} · {cfg['identifier']} → {target}")
        print(access)
        if service != "github":
            print("Google also shares your account ID and email. Ratchet uses the ID to check your account.")
        print("Use your approved OAuth client. Choose the original account and source. No imports or sync approval.")
        print("Provider consent may remain even if you cancel. Revoke it in your provider settings if needed.")
        if input("Type RECONNECT to open browser sign-in: ") != "RECONNECT":
            print("Cancelled.")
            return 0
        _check(store, cfg, bound, prior)
        saved = connect_store.browser_bundle(store, cfg, bound)
        selection = connect._select(service, existing=(cfg["identifier"], bound))
        if not selection:
            print("Cancelled. Saved credentials unchanged.")
            return 0
        provider, api, subject, choice = selection
        identifier = choice.label if service == "github" else choice.identifier
        if (choice.service != service or digest(service, subject) != bound["account"]
                or identifier != cfg["identifier"] or digest(service, subject, choice.identifier) != bound["source"]):
            raise Problem("Choose the original provider account and source. Saved credentials unchanged.")

        print(f"Review {title} · provider account ID {subject}")
        print(f"Selected {choice.label} · source {choice.identifier}")
        print(f"Destination {target} · check your local server and port before saving.")
        print("Replace the provider credentials and local Ratchet password. Local sync will stay off.")
        if bound["backend"] == "keychain":
            print("Credentials stay in your default macOS Keychain.")
            challenge = "SAVE KEYCHAIN"
        else:
            print("Credentials stay in a private PLAINTEXT file (0600). Keep it outside shared or synced folders.")
            challenge = "SAVE FILES"
        if input(f"Type {challenge} to continue: ") != challenge:
            print("Cancelled. Saved credentials unchanged.")
            return 0
        _check(store, cfg, bound, prior)
        password = connect._secret("Local Ratchet password: ")
        identity = connect_sources.verify(api, choice, expected_owner=subject)
        if digest(service, subject, identity) != bound["source"]:
            raise Problem("The original source changed. Saved credentials unchanged.")
        _check(store, cfg, bound, prior)
        with authenticated(cfg, {"password": password}) as local:
            current = local.sync("status", bound["source"], service)
            if current["consent"] != (prior["consent"] if prior else None):
                raise Problem("Server consent changed. Review the source in Hex. Saved credentials unchanged.")

        _check(store, cfg, bound, prior)
        connect_store.replace_credentials(store, cfg, bound, provider, password, expected=saved)

    print("Credentials replaced. Local sync is off. Review READ and ENABLE separately to resume.")
    print("Set $store to this connection's absolute private directory before running these commands.")
    for action in ("enable", "once", "run"):
        print(f'./ratchet personal sync {action} "$store"')
    return 0

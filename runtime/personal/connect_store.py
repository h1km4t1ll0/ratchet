"""Publish a reviewed browser connection without changing manual sync directories."""

from contextlib import contextmanager, suppress
import hmac
import json
import os
from pathlib import Path
import re
import secrets

from . import connect_keychain
from .client import Problem, Revoked, unique_fields
from .sync_api import check_password, config, digest
from .sync_auth import check_credentials
from .sync_store import Store


_INVALID = "Connection changed. Use the original private directory and account settings."


def _binding(path, cfg, record):
    # The Keychain account is derived from this destination and a fresh random
    # nonce. A copied reference cannot select a different connection's item.
    return digest("ratchet-connect-v1", os.getuid(), str(path), json.dumps(cfg, sort_keys=True),
                  record["backend"], record["nonce"], record["account"], record["source"])


def connection(store, cfg):
    record = store.read("connection.json", optional=True)
    if record is None:
        return None  # Existing setup and externally provisioned credentials.
    fields = ("nonce", "account", "source", "binding")
    if (set(record) != {"backend", *fields} or record["backend"] not in ("keychain", "files")
            or any(type(record[k]) is not str or not re.fullmatch("[0-9a-f]{64}", record[k]) for k in fields)
            or not hmac.compare_digest(record["binding"], _binding(store.location(), cfg, record))):
        raise Revoked(_INVALID)
    return record


def check_grant(store, grant):
    if grant is None:
        return
    linked = connection(store, grant["config"])
    if linked is None:
        if "binding" in grant:
            raise Revoked(_INVALID)
        return
    if any(linked[field] != grant.get(field) for field in ("account", "source", "binding")):
        raise Revoked(_INVALID)


def credential(store, cfg, name):
    """Select the storage backend before touching any provider or local password."""
    if name not in ("provider", "ratchet"):
        raise Problem("Invalid credential request.")
    record = connection(store, cfg)
    if record is None:
        return store.read(name + ".json")
    return browser_bundle(store, cfg, record)[name]


def browser_bundle(store, cfg, record):
    """Read both fields from one matching item, including across a Keychain prompt."""
    if record is None or connection(store, cfg) != record:
        raise Revoked(_INVALID)
    if record["backend"] == "keychain":
        raw = connect_keychain.read(record["binding"])
        try:
            bundle = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        except (ValueError, RecursionError):
            raise Problem("Cannot read the saved Keychain connection.") from None
    else:
        bundle = store.read("secrets.json")
    if (type(bundle) is not dict or set(bundle) != {"binding", "provider", "ratchet"}
            or bundle["binding"] != record["binding"]
            or any(type(bundle[k]) is not dict for k in ("provider", "ratchet"))
            or connection(store, cfg) != record):
        raise Revoked(_INVALID)
    return bundle


def replace_credentials(store, cfg, record, provider, password, *, expected=None):
    """Rotate one reviewed bundle while reconnect holds the worker and control locks."""
    from .sync_poll import grant
    prior = grant(store)
    if (record is None or config(store.read("config.json")) != cfg
            or prior and (prior["running"] or prior["config"] != cfg or prior["consent"] is None)):
        raise Revoked(_INVALID)
    check_grant(store, prior)
    check_credentials(cfg["service"], provider, connected=True)
    local = dict(password=password)
    check_password(local)
    previous = browser_bundle(store, cfg, record)
    if (expected is not None and previous != expected or grant(store) != prior
            or config(store.read("config.json")) != cfg or connection(store, cfg) != record):
        raise Revoked(_INVALID)
    bundle = dict(binding=record["binding"], provider=provider, ratchet=local)
    if record["backend"] == "keychain":
        connect_keychain.update(record["binding"], json.dumps(bundle, separators=(",", ":")).encode())
    else:
        store.write("secrets.json", bundle)


@contextmanager
def _new_directory(path):
    # Resolve each component without following links and create only the last
    # directory. Never replace an existing connection, even after a race.
    parent = None
    try:
        if not path.is_absolute() or ".." in path.parts or path.parent != Path.home():
            raise Problem("Choose a private home directory without symbolic links.")
        for part in path.parent.parts:
            old = parent
            parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=old)
            if old is not None:
                os.close(old)
        info = os.fstat(parent)
        if info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise Problem("Use an owner-controlled home directory.")
        os.mkdir(path.name, 0o700, dir_fd=parent)
        created = os.stat(path.name, follow_symlinks=False, dir_fd=parent)
        try:
            with Store(path) as store:
                if not os.path.samestat(created, store.identity()):
                    raise Problem(_INVALID)
                yield store
        except BaseException:
            with suppress(OSError):
                if os.path.samestat(created, os.stat(path.name, follow_symlinks=False, dir_fd=parent)):
                    os.rmdir(path.name, dir_fd=parent)
            raise
    finally:
        if parent is not None:
            os.close(parent)


def publish(path, cfg, provider, password, account, source, backend):
    if (backend not in ("keychain", "files") or config(cfg) != cfg
            or not re.fullmatch(r"\.ratchet-sync-[a-z0-9][a-z0-9_-]{0,31}", path.name)):
        raise Problem("Invalid connection settings.")
    record = dict(backend=backend, nonce=secrets.token_hex(32), account=account, source=source)
    key = record["binding"] = _binding(path, cfg, record)
    bundle = dict(binding=key, provider=provider, ratchet=dict(password=password))
    with _new_directory(path) as store:
        adding = False
        try:
            store.write("config.json", cfg)
            # Write the reference first so interrupted connections can be forgotten.
            store.write("connection.json", record)
            if connection(store, cfg) != record:
                raise Problem(_INVALID)
            if backend == "keychain":
                adding = True
                connect_keychain.put(key, json.dumps(bundle, separators=(",", ":")).encode())
            else:
                store.write("secrets.json", bundle)
        except BaseException as error:
            if adding and isinstance(error, (KeyboardInterrupt, InterruptedError)):
                # SecItemAdd may have committed. Keep the opaque reference
                # so forget can remove that exact item without a login.
                raise Problem("Save interrupted. Use sync forget on this directory before reconnecting.") from None
            for name in ("secrets.json", "connection.json", "config.json"):
                store.delete(name)
            raise


def forget(store):
    """Remove only credentials created by connect. Keep manual setups untouched."""
    import sys
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise Problem("Use a private terminal to forget a connection.")
    with store.lock("worker.lock"), store.lock("control.lock"):
        from .sync_poll import grant
        previous = grant(store)
        if previous and previous["running"]:
            raise Problem("Remove or stop the sync grant before forgetting local credentials.")
        cfg = config(store.read("config.json"))
        record = connection(store, cfg)
        if record is None:
            raise Problem("Only browser connections can be forgotten here.")
        print(f"Forget saved credentials for {cfg['service']} · {cfg['tenant']}/{cfg['username']} · {cfg['identifier']}")
        print("This leaves configuration files and provider consent in place.")
        challenge = "FORGET"
        if previous is not None:
            check_grant(store, previous)
            print("This stopped connection may still have server consent and data. Use remove first if possible.")
            print("Forgetting now prevents this worker from removing them later. Manage them in Hex.")
            challenge = "FORGET LOCAL"
        if input(f"Type {challenge} to delete these local credentials: ") != challenge:
            print("Cancelled.")
            return 0
        if (grant(store) != previous or config(store.read("config.json")) != cfg
                or connection(store, cfg) != record):
            raise Problem(_INVALID)
        if record["backend"] == "keychain":
            connect_keychain.delete(record["binding"])
        else:
            store.delete("secrets.json")
        if previous is not None:
            store.delete("state.json")
            store.delete("grant.json")
        store.delete("connection.json")
    print("Local credentials removed. Revoke provider access separately.")
    return 0

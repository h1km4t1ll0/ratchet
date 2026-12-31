"""One interactive browser sign-in, a private source review and optional sync consent."""

from functools import partial
import getpass
import os
from pathlib import Path
import re
import sys
import warnings

from . import connect_keychain, connect_loopback, connect_sources
from .client import Agenda, Problem
from .connect_github import github
from .connect_google import google
from .connect_picker import Picker
from .connect_store import connection, publish
from .sync_api import authenticated, config, digest
from .sync_store import Store


_PROVIDERS = {
    "calendar": ("Google Calendar", "Read your calendar list and events on calendars you own."),
    "drive": ("Google Drive", "Read file metadata across your Drive, including outside the selected folder."),
    "github": ("GitHub", "Read public data only. Private repositories require manual sync setup."),
}


def _secret(prompt):
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            return getpass.getpass(prompt)
        except (OSError, getpass.GetPassWarning):
            raise Problem("Use a private terminal with hidden input.") from None


def _destination(service):
    tenant = input("Ratchet workspace [default]: ").strip() or "default"
    username = input("Ratchet username: ").strip()
    try:
        port = int(input("Trusted Ratchet port on 127.0.0.1 [7341]: ").strip() or "7341")
        interval = int(input("Minutes between checks [15]: ").strip() or "15") * 60
    except ValueError:
        raise Problem("Enter a numeric port and interval.") from None
    Agenda(port, tenant, username)  # Validate the local destination before opening a browser.
    if not 300 <= interval <= 86400:
        raise Problem("Choose an interval of 5 to 1440 minutes.")
    label = input(f"Local name for this connection [{service}]: ").strip() or service
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", label):
        raise Problem("Choose 1 to 32 lowercase letters, digits, hyphens or underscores. Start with a letter or digit.")
    path = Path.home() / (".ratchet-sync-" + label)
    if os.path.lexists(path):
        raise Problem("That name is already in use. Choose a new name.")
    return path, dict(service=service, tenant=tenant, username=username, port=port, interval=interval)


def _select(service, *, existing=None):
    provider = "github" if service == "github" else "google"
    kind = "GitHub OAuth App" if provider == "github" else "Google Desktop OAuth"
    client_id = _secret(f"{kind} client ID: ")
    client_secret = _secret(f"{kind} client secret: ")
    print("Sign in with the intended account in your default browser. Choose one source, then return here.",
          flush=True)
    with Picker() as picker:
        receive = partial(connect_loopback.ask, provider=provider, picker_url=picker.url)
        if provider == "github":
            credentials, api, subject = github(client_id, client_secret, receive)
        else:
            credentials, api, subject = google(service, client_id, client_secret, receive)
        if existing is None:
            options = connect_sources.choices(service, api, expected_owner=subject)
        else:
            identifier, bound = existing
            if digest(service, subject) != bound["account"]:
                raise Problem("Sign in with the original provider account.")
            original = connect_sources.current(service, api, identifier, expected_owner=subject)
            name = original.label if service == "github" else original.identifier
            if name != identifier or digest(service, subject, original.identifier) != bound["source"]:
                raise Problem("The original collection changed. Review access before continuing.")
            options = [original]
        if not options:
            raise Problem("No eligible sources on the first page. Check your account or use manual sync setup.")
        labels = [s.label if service == "github" or s.label == s.identifier else f"{s.label} · {s.identifier}" for s in options]
        index = picker.choose(service, labels)
        if index is None:
            return None
        if type(index) is not int or not 0 <= index < len(options):
            raise Problem("Invalid source selection.")
        return credentials, api, subject, options[index]


def connect(service, enable):
    if not all(stream.isatty() for stream in (sys.stdin, sys.stdout, sys.stderr)):
        raise Problem("Use a private interactive terminal to connect an account.")
    service = service or input("Connect calendar, drive or github: ").strip()
    if service not in _PROVIDERS:
        raise Problem("Choose calendar, drive or github.")
    path, destination = _destination(service)
    title, access = _PROVIDERS[service]
    target = f"{destination['tenant']}/{destination['username']} on 127.0.0.1:{destination['port']}"
    use_keychain = connect_keychain.available()
    print(f"{title} → {target}")
    print(access)
    if service != "github":
        print("Google also shares your account ID and email. Ratchet uses the ID to check your account.")
    print("Use your approved OAuth client. Sign-in reads account and collection metadata. No imports yet.")
    print("Provider consent may remain even if you cancel. Revoke it in your provider settings if needed.")
    if use_keychain:
        print("If you save, credentials go to your default macOS Keychain.")
    else:
        print("If you save, credentials go to a private plaintext file on this host.")
    if input("Type CONNECT to open browser sign-in: ") != "CONNECT":
        print("Cancelled.")
        return 0
    selected = _select(service)
    if not selected:
        print("Cancelled. No local credentials saved.")
        return 0
    credentials, api, subject, choice = selected
    identifier = choice.label if service == "github" else choice.identifier
    cfg = config(dict(destination, identifier=identifier))
    print(f"Review {title} · provider account ID {subject}")
    print(f"Selected {choice.label} · source {choice.identifier}")
    print(f"Destination {target} · every {cfg['interval'] // 60} minutes")
    print(f"Store configuration and source ID in $HOME/{path.name}. Check the server and port before saving.")
    print("Ratchet will verify your local login and selection before saving. Ongoing sync needs separate approval.")
    if use_keychain:
        print("Save the provider credentials and local Ratchet password in macOS Keychain.")
        challenge = "SAVE KEYCHAIN"
    else:
        print("Save the provider credentials and local Ratchet password as PLAINTEXT (0600).")
        print("Use only a private, trusted home directory outside shared folders, backups and cloud sync.")
        challenge = "SAVE FILES"
    if input(f"Type {challenge} to continue: ") != challenge:
        print("Cancelled. No local credentials saved.")
        return 0
    password = _secret("Local Ratchet password: ")
    with authenticated(cfg, {"password": password}):
        pass
    identity = connect_sources.verify(api, choice, expected_owner=subject)
    account = digest(service, subject)
    source = digest(service, subject, identity)
    publish(path, cfg, credentials, password, account, source, "keychain" if use_keychain else "files")
    print("Connection saved. You can cancel the next review and enable later.")
    for action in ("enable", "once", "run"):
        print(f'./ratchet personal sync {action} "$HOME/{path.name}"')
    with Store(path) as store:
        bound = connection(store, cfg)
        if not bound or (bound["account"], bound["source"]) != (account, source):
            raise Problem("Connection changed. Review your saved settings.")
        return enable(store)

"""Create new, local-only sync files with no command-line or shell secrets."""

import getpass
import os
import plistlib
from pathlib import Path
import re
import sys
import warnings

from .client import Problem
from .sync_api import config
from .sync_store import Store


def launch_definition(workspace, python, directory):
    """Common per-login schedule for the manual export and managed worker."""
    from .sync_api import digest
    return {
        "Label": "local.ratchet.sync." + digest(str(workspace), str(Path(directory)))[:16],
        "ProgramArguments": [python, "-I", "-B", "-c",
                             'import runpy,sys;sys.path.insert(0,sys.argv.pop(1));'
                             'runpy.run_module("runtime.personal",run_name="__main__")',
                             str(workspace), "sync", "run", directory],
        "WorkingDirectory": str(workspace),
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "ThrottleInterval": 60,
        "ProcessType": "Background",
    }


def launch_agent(directory, record):
    """Print a user agent definition for inspection. Never install a job or acquire consent."""
    if not record or not record["running"]:
        raise Problem("Enable sync first.")
    job = launch_definition(Path(__file__).resolve().parents[2], sys.executable, directory)
    print(plistlib.dumps(job).decode("utf-8"), end="")
    return 0


def setup():
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise Problem("Use a private interactive terminal to set up sync.")
    service = input("Source (calendar, drive or github): ").strip()
    prompt = {"calendar": "Calendar ID", "drive": "Drive folder ID", "github": "GitHub owner/repo"}
    if service not in prompt:
        raise Problem("Unknown source.")
    cfg = config(dict(service=service, identifier=input(prompt[service] + ": ").strip(),
                      tenant=input("Ratchet workspace [default]: ").strip() or "default",
                      username=input("Ratchet username: ").strip(),
                      port=int(input("Trusted Ratchet port on 127.0.0.1 [7341]: ") or "7341"),
                      interval=int(input("Minutes between checks [15]: ") or "15") * 60))
    label = input("Local name for this connection (e.g. work): ").strip()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", label):
        raise Problem("Choose a short lowercase name using a-z, digits, hyphens or underscores.")
    folder = ".ratchet-sync-" + label
    home = Path.home()
    path = home / folder
    if os.path.lexists(path):
        raise Problem("That name is already in use. Choose a new name.")
    print(f"Save credentials in $HOME/{folder} as private plaintext files (0600).")
    print("Use a trusted account and disk. Setup makes no requests and grants no access.")
    if input("Type SAVE to continue: ") != "SAVE":
        print("Cancelled.")
        return 0
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        password = getpass.getpass("Local Ratchet password: ")
        if len(password) < 12 or len(password.encode()) > 72:
            raise Problem("Check the Ratchet password length.")
        fields = ("token",) if service == "github" else ("client_id", "client_secret", "refresh_token")
        credentials = {field: getpass.getpass(service + " " + field + ": ") for field in fields}
        if any(not re.fullmatch(r"[!-~]{1,4096}", value) for value in credentials.values()):
            raise Problem("Invalid provider credentials.")

    # Never overwrite an existing folder. Roll back only our own new records.
    path.mkdir(mode=0o700)
    try:
        with Store(path) as store:
            written = []
            try:
                for name, value in (("config.json", cfg), ("provider.json", credentials),
                                    ("ratchet.json", {"password": password})):
                    written.append(name)
                    store.write(name, value)
            except BaseException:
                for name in written:
                    store.delete(name)
                raise
    except BaseException:
        path.rmdir()
        raise
    print("Review and authorize the connection, then start the foreground worker.")
    for action in ("enable", "run"):
        print(f'./ratchet personal sync {action} "$HOME/{folder}"')
    return 0

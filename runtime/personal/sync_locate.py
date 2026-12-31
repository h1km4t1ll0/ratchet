"""Find a matching local setup by the non-secret hint displayed in From Hex."""

from pathlib import Path
import re

from .client import Problem
from .sync_poll import grant
from .sync_store import Store


def locate(hint):
    if not isinstance(hint, str) or not re.fullmatch(r"[a-f0-9]{8}", hint):
        raise Problem("Use the eight lowercase letters and digits shown in Account sync.")

    # A short hint can collide across accounts and hosts. Never use one to
    # select credentials, authorize a scan or mutate an existing connection.
    matches = []
    for path in Path.home().iterdir():
        if not re.fullmatch(r"\.ratchet-sync-[a-z0-9][a-z0-9_-]{0,31}", path.name):
            continue
        try:
            with Store(path) as store:
                record = grant(store)
                if not record or not record["source"].startswith(hint):
                    continue
                store.location()
                matches.append(path.name)
        except Problem:
            # One unreadable sibling must not disclose a path or provider.
            continue
        if len(matches) > 1:
            raise Problem("More than one local connection matches. Check the original setup directory.")
    if not matches:
        raise Problem("No matching grant found. Check the original host and private setup directory.")
    print("Possible local match. Check the directory before running this read-only status command.")
    print(f'./ratchet personal sync status "$HOME/{matches[0]}"')
    return 0

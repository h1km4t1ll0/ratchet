"""Prepare or validate the optional reference checkout without touching user files."""

import argparse
import json
from pathlib import Path
import subprocess


def checkout(target, *, fetch=False):
    pin = json.loads(Path(__file__).with_name("reference.json").read_text(encoding="utf-8"))

    def git(*args):
        return subprocess.check_output(
            ["git", "--no-replace-objects", "-C", str(target), *args], text=True
        ).strip()

    if fetch:
        target.mkdir(mode=0o700)
        git("init", "--quiet")
        git("fetch", "--depth=1", pin["remote"], pin["revision"])
        git("checkout", "--detach", pin["revision"])
    if Path(git("rev-parse", "--show-toplevel")).resolve() != target.resolve():
        raise ValueError("Expected the reference checkout root")
    if git("rev-parse", "HEAD") != pin["revision"]:
        raise ValueError("Reference revision mismatch")
    if git("status", "--porcelain", "--untracked-files=normal"):
        raise ValueError("Reference checkout has local changes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="create a new checkout")
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    checkout(args.target, fetch=args.fetch)

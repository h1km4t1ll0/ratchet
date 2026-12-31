#!/usr/bin/env python3
"""Measure or replay a matched campaign. Only 'run' can start agent drivers."""

import argparse
from decimal import Decimal
import json
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import campaign
import protocol
import reporting


def rate(text):
    if not re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,8})?", text):
        raise argparse.ArgumentTypeError("Use a nonnegative decimal rate")
    return Decimal(text)


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="action", required=True)
    commands.add_parser("plan", help="print prompts, file digests, model and limits offline")
    new = commands.add_parser("new", help="create a private empty campaign")
    new.add_argument("directory", type=Path)
    new.add_argument("--source", required=True, choices=["live", "import"])
    new.add_argument("--host", required=True, help="short public machine label")
    new.add_argument("--threads", required=True, type=int)
    new.add_argument("--ratchet-revision", help="recorded Git revision for import")
    new.add_argument("--engine-sha256", help="recorded engine hash for import")
    run = commands.add_parser("run", help="run both matched drivers serially, resuming after recorded turns")
    run.add_argument("directory", type=Path)
    run.add_argument("--through", type=int, default=len(protocol.TASKS), help="last pair number, inclusive")
    ingest = commands.add_parser("import", help="ingest one matched driver's original logs offline")
    ingest.add_argument("directory", type=Path)
    ingest.add_argument("--pair", required=True, type=int)
    ingest.add_argument("--agent", required=True, choices=[*protocol.AGENTS, protocol.PIN["package"]])
    ingest.add_argument("--stdout", required=True, type=Path)
    ingest.add_argument("--stderr", required=True, type=Path)
    ingest.add_argument("--exit", required=True, type=int)
    report = commands.add_parser("report", help="recheck all trials and show paired outcomes")
    report.add_argument("directory", type=Path)
    report.add_argument("--usd-per-million", type=rate, help="optional uniform rate for estimating cost")
    report.add_argument("--markdown", action="store_true")
    diff = commands.add_parser("diff", help="show fixes and regressions on identical inputs")
    diff.add_argument("before", type=Path)
    diff.add_argument("after", type=Path)
    return cli


def main(args=None):
    cli = parser()
    options = cli.parse_args(args)
    try:
        if options.action == "plan":
            data = protocol.plan()
        elif options.action == "new":
            data = campaign.create(options.directory, options.source, options.host, options.threads,
                                   options.ratchet_revision, options.engine_sha256)
        elif options.action == "run":
            data = campaign.run(options.directory, options.through)
        elif options.action == "import":
            agent = "reference" if options.agent == protocol.PIN["package"] else options.agent
            trial = protocol.trial(options.pair, agent)
            data = campaign.import_logs(options.directory, trial, options.stdout, options.stderr, options.exit)
        elif options.action == "report":
            data = reporting.report(options.directory, options.usd_per_million)
            if options.markdown:
                data = reporting.markdown(data)
        else:
            data = reporting.compare(options.before, options.after)
    except (OSError, ValueError, RecursionError, OverflowError, subprocess.CalledProcessError) as error:
        cli.error(str(error))
    print(data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()

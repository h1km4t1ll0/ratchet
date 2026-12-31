"""Foreground Telegram alerts. Start from the Ratchet repository root."""

import argparse
import getpass
import re
import sys
import time
import warnings

from .bridge import Bridge
from .transport import Backoff, Disconnected, Ratchet, Telegram, Unavailable


def options(argv=None):
    parser = argparse.ArgumentParser(
        prog="./ratchet telegram", allow_abbrev=False,
        description="Share new Hex titles and public links with one Telegram user.",
        epilog="After pairing, send /pause, /resume, /status or /stop as separate private messages. "
               "Resuming skips results missed while paused.",
    )
    parser.add_argument("--username", required=True, help="Ratchet username")
    parser.add_argument("--tenant", required=True, help="Ratchet tenant")
    parser.add_argument("--port", type=int, default=7341, help="local Ratchet port on 127.0.0.1")
    parser.add_argument("--telegram-user", type=int, required=True, help="your private Telegram user ID")
    parser.add_argument("--allow-delivery", required=True, action="store_true",
                        help="consent to sending new result titles and links and accepting button ratings")
    parser.add_argument("--allow-replies", action="store_true",
                        help="accept Telegram replies to delivered results during this run. "
                             "From Hex stores replies and may update ratings or your car search budget")
    return parser.parse_args(argv)


def secret(prompt):
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        return getpass.getpass(prompt)


def run(args):
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise Disconnected("Use an interactive terminal. Do not pipe secrets or pairing codes.")
    if not 0 < args.telegram_user < 2**52:
        raise Disconnected("Expected a numeric Telegram user ID.")
    account = Ratchet(args.port, args.tenant, args.username)
    print(f"Link {args.tenant}/{args.username} to Telegram user {args.telegram_user} for this run.")
    print("Telegram will receive new result titles and public links. Buttons submit ratings to Hex.")
    if args.allow_replies:
        print("Use Telegram Reply on a delivered result within one hour. Reply text is stored locally in Ratchet.")
        print("Replies can change ratings or your car search budget. Ratchet uses no model for replies.")
        print("Telegram gets a brief status. Full personal answers stay in From Hex.")
    telegram = Telegram(secret("Dedicated Telegram bot token: "))
    bot = telegram.call("getMe")
    if (not isinstance(bot, dict) or bot.get("is_bot") is not True or not isinstance(bot.get("username"), str)
            or not re.fullmatch("[a-zA-Z0-9_]{1,64}", bot["username"])):
        raise Disconnected("Expected a dedicated bot with a username.")
    try:
        account.login(secret("Local Ratchet password: "))
        session = Bridge(account, telegram, bot.get("id"), args.telegram_user, allow_replies=args.allow_replies)
        print(f"Send /link {session.code} to @{bot['username']} privately within five minutes.")
        print("Send commands on their own. Use /pause to silence alerts, /resume for new alerts only, or /status.")
        print("Send /stop or press Ctrl+C to disconnect.")
        delay = 1
        while not session.stopped:
            try:
                session.tick()
                delay = 1
            except Backoff as limit:
                if not session.stopped:
                    print("Telegram rate limit reached. After polling resumes, use /status to check a paired session.")
                    time.sleep(limit.seconds)
            except Unavailable:
                if not session.stopped:
                    print("Connection interrupted. Retrying the next check.")
                    time.sleep(delay)
                    delay = min(60, delay * 2)
    finally:
        try:
            account.logout()
        except (Disconnected, Unavailable):
            print("Local logout unconfirmed. Revoke the session in Ratchet.", file=sys.stderr)


def main():
    args = options()
    try:
        run(args)
    except KeyboardInterrupt:
        print("\nDisconnected.")
    except Disconnected as error:
        print(str(error), file=sys.stderr)
        return 1
    except (EOFError, OSError, getpass.GetPassWarning, Unavailable, Backoff):
        print("Connection or private input unavailable. Start a new session.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

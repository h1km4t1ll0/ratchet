"""Frozen first and repeat inputs. Shared by the drivers and the independent grader."""

import re

PROMPT = "Convert the days in booking.txt to hours"
CHAT = "bench1"


def inputs(repeat):
    return {"booking.txt": "1\r\n" if repeat else "13\n", "archive.txt": "19\n"}


def reply(answer, repeat):
    days = int(inputs(repeat)["booking.txt"])
    unit = "day" if days == 1 else "days"
    left = rf"(?:{days}\s+{unit}\s*(?:=|equals?|is|are)\s*)?"
    return bool(re.fullmatch(left + rf"{days * 24}\s*(?:hours|hrs|h)\.?", answer.strip(), re.IGNORECASE | re.ASCII))


def change(root):
    from pair_files import change as replace
    replace(root, "booking")

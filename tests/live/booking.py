"""Frozen first and repeat inputs. Shared by the drivers and the independent grader."""

import os
import re
import stat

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
    """Update just the intended file while the agent is stopped."""
    from recorder import assess

    if not assess("booking", "", root, False)["ok"]:
        raise ValueError("First turn changed the workspace")
    with_dir = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fd = os.open("booking.txt", os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=with_dir)
        with os.fdopen(fd, "wb") as file:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("Unsafe fixture replacement")
            file.truncate(0)
            file.write(inputs(True)["booking.txt"].encode("ascii"))
    finally:
        os.close(with_dir)
    if not assess("booking", "", root, True)["ok"]:
        raise ValueError("Unexpected second workspace")

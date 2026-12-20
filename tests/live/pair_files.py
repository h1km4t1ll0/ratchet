"""Shared frozen fixture transitions and checks for the private two-turn driver."""

import os
import stat

from cases import workspace
import shares


def primary(case):
    return {"booking": "booking.txt", "shares": "total.txt"}[case]


def operands(case, repeat):
    path = primary(case)
    value = workspace(case, repeat)[path].strip()
    output = shares.amounts(repeat)[0] if case == "shares" else int(value) * 24
    return path, value, str(output)


def change(root, case):
    """Update just the intended file while the agent is stopped."""
    from recorder import assess

    name = primary(case)
    if not assess(case, "", root, False)["ok"]:
        raise ValueError("First turn changed the workspace")
    with_dir = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fd = os.open(name, os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=with_dir)
        with os.fdopen(fd, "wb") as file:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("Unsafe fixture replacement")
            file.truncate(0)
            file.write(workspace(case, True)[name].encode("ascii"))
    finally:
        os.close(with_dir)
    if not assess(case, "", root, True)["ok"]:
        raise ValueError("Unexpected second workspace")

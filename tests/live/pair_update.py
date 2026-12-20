"""One controlled fixture change between completed agent processes."""

from pathlib import Path
import sys

from booking import change


if sys.argv[1:] == ["ratchet"]:
    change(Path("/test"))
elif sys.argv[1:] == ["reference"]:
    from after_timeout import data_directory
    drives = data_directory() / "task_drives"
    if drives.is_symlink() or drives.joinpath("bench2").exists():
        raise ValueError("Expected one private task drive")
    change(drives / "bench1")
    # Keep the original directory and files, with a unique ID for turn two.
    # This avoids silently retrieving a completed task by its first ID.
    (drives / "bench1").rename(drives / "bench2")
else:
    raise ValueError("Expected one supported agent")

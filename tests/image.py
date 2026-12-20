"""Inspect a built engine image without starting the service or mounting user data."""

import argparse
from io import BytesIO
from pathlib import Path
import subprocess
import tarfile


def docker(*args):
    return subprocess.check_output(["docker", *args])


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(image, engine):
    container = docker("create", "--network", "none", "--read-only", "--", image).decode().strip()
    try:
        user = docker("inspect", "--format", "{{.Config.User}}", container).decode().strip()
        require(user == "10001:10001", "Expected the unprivileged engine user")
        # Never start the container or extract image paths onto the host.
        files = BytesIO(docker("cp", container + ":/app", "-"))
    finally:
        docker("rm", container)

    expected = {"app/ratchet": engine}
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "src"]).decode().split("\0")
    for path in map(Path, tracked):
        if path.suffix == ".rt":
            expected["app/source/" + path.relative_to("src").as_posix()] = path
    require("app/source/main.rt" in expected, "Run from the repository root")

    with tarfile.open(fileobj=files) as archive:
        for member in archive:
            name = member.name
            require(member.uid == 0 and member.gid == 0, "Expected root ownership of " + name)
            require(not member.mode & 2, "Engine can overwrite " + name)
            if member.isdir():
                require(member.mode & 5 == 5, "Engine cannot traverse " + name)
                continue
            require(member.isfile() and name in expected, "Unexpected image entry " + name)
            require(member.mode & 4, "Engine cannot read " + name)
            require(bool(member.mode & 1) == (name == "app/ratchet"), "Unexpected execute mode on " + name)
            require(archive.extractfile(member).read() == expected.pop(name).read_bytes(), "Stale image file " + name)
    require(not expected, "Missing image files " + str(sorted(expected)))
    print("PASS  image contains the exact engine and readable source tree for UID 10001")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("--engine", type=Path, default=Path("build/runtime/ratchet"))
    args = parser.parse_args()
    verify(args.image, args.engine)

"""One private directory per campaign and one immutable slot per scheduled turn."""

from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import stat
import subprocess
import time

from protocol import ROOT, TASKS, command, decode, digest, encode, manifest, require, schedule
from scoring import measure

MAX_LOG = 2 * 1024 * 1024


def read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_size <= MAX_LOG, "Expected a bounded regular file")
        data = stream.read(MAX_LOG + 1)
        require(len(data) == info.st_size, "Unstable evidence file")
        return data


def write_json(path, value):
    with path.open("xb") as stream:
        stream.write(encode(value).encode("utf-8") + b"\n")


def binary_identity():
    binary = ROOT / "build" / "runtime" / "ratchet"
    require(binary.is_file() and os.access(binary, os.X_OK), "Build the Ratchet engine first")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    changes = subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT)
    require(not changes, "Use a clean benchmark checkout and keep results under build/ or outside the checkout")
    return revision, digest(binary.read_bytes())


def create(root, source, host, threads, revision=None, binary=None):
    if source == "live":
        require(not revision and not binary, "Live runs record the local engine")
        revision, binary = binary_identity()
    meta = manifest(source, host, threads, revision, binary)
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    write_json(root / "campaign.json", meta)
    return meta


def metadata(root):
    require(root.is_dir() and not root.is_symlink(), "Invalid campaign directory")
    record = decode(read(root / "campaign.json"))
    required = ("source", "host", "threads", "ratchet_revision", "engine_sha256")
    require(isinstance(record, dict) and all(key in record for key in required), "Incomplete campaign manifest")
    expected = manifest(*(record[key] for key in required))
    require(encode(record) == encode(expected), "Campaign protocol or drivers differ from this checkout")
    allowed = {"campaign.json"} | {slot(root, trial).name for trial in schedule()}
    require(set(os.listdir(root)) <= allowed, "Unexpected files or trials in campaign directory")
    return record


def slot(root, trial):
    return root / f"{trial['pair']:02d}-{trial['agent']}"


def seal(folder, meta, trial, exit_code, started=None, finished=None):
    record = {
        "campaign_sha256": digest(encode(meta).encode()), "trial": trial, "exit": exit_code,
        "started_ns": started, "finished_ns": finished,
        "log_sha256": digest(read(folder / "stdout.log")), "events_sha256": digest(read(folder / "stderr.log")),
    }
    write_json(folder / "turn.json", record)


def evaluate(folder, meta, trial):
    require(folder.is_dir() and not folder.is_symlink(), "Invalid trial directory")
    if not (folder / "turn.json").exists():
        return {"status": "interrupted"}
    require(set(os.listdir(folder)) == {"turn.json", "stdout.log", "stderr.log"}, "Unexpected evidence files")
    record = decode(read(folder / "turn.json"))
    require(isinstance(record, dict) and encode(record.get("trial")) == encode(trial), "Wrong trial slot")
    require(record.get("campaign_sha256") == digest(encode(meta).encode()), "Wrong campaign")
    log, events = read(folder / "stdout.log"), read(folder / "stderr.log")
    require(digest(log) == record.get("log_sha256") and digest(events) == record.get("events_sha256"),
            "Evidence changed")
    result = measure(trial, log.decode("utf-8"), events.decode("utf-8"), record.get("exit"))
    if meta["source"] == "live":
        start, stop = record.get("started_ns"), record.get("finished_ns")
        require(type(start) is int and type(stop) is int and 0 < start <= stop, "Invalid run times")
        result.update(started_ns=start, finished_ns=stop)
    return result


def import_logs(root, trial, stdout, stderr, exit_code):
    meta = metadata(root)
    require(meta["source"] == "import", "Use a separate import campaign")
    log, events = read(stdout), read(stderr)
    result = measure(trial, log.decode("utf-8"), events.decode("utf-8"), exit_code)
    folder = slot(root, trial)
    folder.mkdir(mode=0o700)
    for name, data in (("stdout.log", log), ("stderr.log", events)):
        with (folder / name).open("xb") as out:
            out.write(data)
    seal(folder, meta, trial, exit_code)
    return result


def rows(root, meta):
    previous_end = 0
    gap = False
    for trial in schedule():
        folder = slot(root, trial)
        if not (folder.exists() or folder.is_symlink()):
            gap = True
            result = {"status": "missing"}
        else:
            try:
                result = evaluate(folder, meta, trial)
                if meta["source"] == "live" and "started_ns" in result:
                    require(not gap and result["started_ns"] >= previous_end, "Out-of-order live record")
                    previous_end = result["finished_ns"]
            except (OSError, ValueError, RecursionError, OverflowError):
                result = {"status": "invalid"}
        yield {**trial, **result}


def preflight(meta):
    require(meta["source"] == "live", "Imported evidence cannot become a live run")
    require(binary_identity() == (meta["ratchet_revision"], meta["engine_sha256"]), "Engine or revision changed")
    port = os.environ.get("BENCH_MODEL_PORT", "19875")
    require(port.isascii() and port.isdigit() and 0 < int(port) <= 65535, "Invalid local model port")
    repo, packages = os.environ.get("REFERENCE_REPO"), os.environ.get("REFERENCE_SITE")
    require(repo and packages and (Path(packages) / "openai").is_dir(),
            "Prepare REFERENCE_REPO and REFERENCE_SITE as in docs/AGENT_TASKS.md")
    from checkout import checkout
    checkout(Path(repo))


@contextmanager
def locked(root):
    with (root / "campaign.json").open("rb") as metadata_file:
        fcntl.flock(metadata_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def run(root, through=len(TASKS)):
    require(1 <= through <= len(TASKS), "Invalid pair number")
    meta = metadata(root)
    preflight(meta)
    executed = 0
    with locked(root):
        previous = list(rows(root, meta))
        require(all(row["status"] not in ("interrupted", "invalid") for row in previous),
                "Preserve the interrupted or invalid record and start a fresh campaign")
        for trial, existing in zip(schedule(), previous):
            if trial["pair"] > through:
                break
            if existing["status"] != "missing":
                continue
            folder = slot(root, trial)
            folder.mkdir(mode=0o700)
            started = time.time_ns()
            with (folder / "stdout.log").open("xb") as log, (folder / "stderr.log").open("xb") as events:
                process = subprocess.run(command(trial), cwd=ROOT, stdin=subprocess.DEVNULL,
                                         stdout=log, stderr=events, check=False)
            seal(folder, meta, trial, process.returncode, started, time.time_ns())
            executed += 1
            if process.returncode:
                # A setup or cleanup error may affect later trials. Keep this slot permanently.
                raise ValueError(f"Driver exited {process.returncode}. Preserved {folder.name}. Check its logs before resuming.")
            evaluate(folder, meta, trial)
    return {"recorded": executed, "through": through}

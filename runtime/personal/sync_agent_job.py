"""Reproduce the exact launchd job for a private, versioned registration."""

import json
import plistlib

from .client import Problem
from .sync_agent_identity import validate
from .sync_setup import launch_definition


def definition(registration):
    r = registration
    if not validate(r):
        raise Problem("Invalid background job registration.")
    job = launch_definition(r["workspace"], r["python"], r["directory"])
    # Before importing any checkout code, reject replaced folders and a
    # changed interpreter. Paths are arguments, never interpolated into code.
    folders = ((r["workspaceDevice"], r["workspaceInode"]), (r["storeDevice"], r["storeInode"]))
    python = tuple(r["python" + field] for field in ("Device", "Inode", "Size", "Mtime"))
    program = (
        "import os,runpy,sys;"
        "p=sys.argv.pop(1);d=sys.argv[3];"
        f"os.getuid()==os.geteuid()=={r['uid']} or sys.exit(0);"
        "os.path.isdir(p) and os.path.isdir(d) and os.path.isfile(sys.executable) or sys.exit(0);"
        "a=os.lstat(p);b=os.lstat(d);c=os.stat(sys.executable);"
        f"((a.st_dev,a.st_ino),(b.st_dev,b.st_ino))=={folders!r} or sys.exit(0);"
        f"(c.st_dev,c.st_ino,c.st_size,c.st_mtime_ns)=={python!r} or sys.exit(0);"
        "a.st_uid in (0,os.getuid()) and b.st_uid==os.getuid() or sys.exit(0);"
        "not (a.st_mode & 0o022 or b.st_mode & 0o077) or sys.exit(0);"
        "sys.path.insert(0,p);runpy.run_module('runtime.personal',run_name='__main__')"
    )
    job.update(WorkingDirectory="/", Program=r["python"], Umask=0o077,
               ProgramArguments=[r["python"], "-I", "-B", "-S", "-c", program,
                                 r["workspace"], "sync", "supervised", r["directory"], r["instance"]])
    return job


def encoded(registration):
    return plistlib.dumps(definition(registration))


def preview(registration, path, domain, record):
    print(f"Login job for {record['config']['service']} · source {record['source'][:8]}")
    print(f"Poll every {record['config']['interval']} seconds while logged in. Restart after a failure.")
    print("The worker can read the approved collection and update its private mirror.")
    print("Installation checks server consent and provider account and source metadata first.")
    print("Startup never approves access. Stopping this job leaves the sync grant and credentials in place.")
    print(f"Domain {domain} · file {path}")
    print("Exact job definition")
    print(json.dumps(definition(registration), indent=2, ensure_ascii=False))

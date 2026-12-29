"""Follow development missions that explicitly enabled local viewing."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import stat

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
ASSETS = {
    "/": (HERE / "watch.html", "text/html; charset=utf-8"),
    "/watch.css": (HERE / "watch.css", "text/css"),
    "/watch.js": (HERE / "watch.js", "text/javascript"),
    "/watch-usage.js": (HERE / "watch-usage.js", "text/javascript"),
    "/share.js": (HERE / "share.js", "text/javascript"),
    "/mark.svg": (ROOT / "web/mark.svg", "image/svg+xml"),
    "/hex.webp": (ROOT / "web/hex.webp", "image/webp"),
}
DRAFT = re.compile(r"draft-[a-zA-Z0-9_-]{1,64}")
LIMIT = 2 * 1024 * 1024


def latest(folder, name=None):
    if folder.resolve() != folder or not folder.is_dir():
        return None
    best = None
    for run in ([folder / name] if name else folder.glob("draft-*")):
        if not DRAFT.fullmatch(run.name) or run.parent != folder:
            continue
        try:
            # Never serve the checkout or a path supplied by a browser.
            directory = os.open(run, os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                fd = os.open("progress.json", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            finally:
                os.close(directory)
            with os.fdopen(fd, "rb") as stream:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT or info.st_nlink != 1:
                    continue
                entry = json.loads(stream.read(LIMIT + 1))
            if (isinstance(entry, dict) and entry.get("branch") == "hex/" + run.name
                    and type(entry.get("started")) is int and (not best or entry["started"] > best["started"])):
                best = entry
        except (OSError, ValueError, RecursionError):
            continue
    return best


class Viewer(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *_):
        pass

    def do_GET(self):
        host = f"127.0.0.1:{self.server.server_port}"
        if self.headers.get("Host") != host or self.headers.get("Origin", "http://" + host) != "http://" + host:
            return self.send_error(403)
        if self.path == "/progress":
            auth = self.headers.get("Authorization", "")
            if not auth.isascii() or not secrets.compare_digest(auth, "Bearer " + self.server.key):
                return self.send_error(403)
            snapshot = latest(self.server.folder, self.server.draft)
            body = json.dumps(snapshot).encode()
            mime = "application/json"
        elif self.path in ASSETS:
            path, mime = ASSETS[self.path]
            body = path.read_bytes()
        else:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; base-uri 'none'; "
                         "frame-ancestors 'none'; form-action 'none'; object-src 'none'")
        self.end_headers()
        self.wfile.write(body)


def viewer(folder, port, draft=None):
    server = ThreadingHTTPServer(("127.0.0.1", port), Viewer)
    server.key = secrets.token_urlsafe(32)
    server.folder = folder
    server.draft = draft
    return server


def main():
    parser = argparse.ArgumentParser(prog="./ratchet watch", description=__doc__)
    parser.add_argument("--port", type=int, default=0, help="Local port (default: choose an available port).")
    parser.add_argument("draft", nargs="?", help="Pin one draft by folder name, e.g. draft-example.")
    args = parser.parse_args()
    if args.draft and not DRAFT.fullmatch(args.draft):
        parser.error("Expected a draft name.")
    if not 0 <= args.port <= 65535:
        parser.error("Invalid port.")
    with viewer(ROOT / "build/develop", args.port, args.draft) as server:
        print(f"http://127.0.0.1:{server.server_port}/#{server.key}", flush=True)
        print("Read-only local viewer. Keep the link private. Press Ctrl+C to stop.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

"""Forward a private container's loopback model port to one Unix socket."""

import socket
import socketserver
import threading


def copy(source, target):
    try:
        while chunk := source.recv(65536):
            target.sendall(chunk)
        target.shutdown(socket.SHUT_WR)
    except OSError:
        pass


class Connection(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX) as upstream:
            upstream.connect("/relay/llm.sock")
            threading.Thread(target=copy, args=(self.request, upstream), daemon=True).start()
            copy(upstream, self.request)


def serve(host):
    server = socketserver.ThreadingTCPServer((host, 19874), Connection)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    serve("0.0.0.0")

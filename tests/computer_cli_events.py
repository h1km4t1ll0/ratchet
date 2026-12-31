"""Synthetic stdin, adapter and broker readiness for the foreground CLI tests."""

import io
import json
from unittest.mock import Mock


class Timeline:
    def __init__(self, events, broker, adapter):
        self.pending = list(events)
        self.stamp = 1000
        self.adapter = adapter.stdout
        self.terminal = io.StringIO("".join((e[0] if isinstance(e, tuple) else e) + "\n"
                                           for e in events if isinstance(e, (tuple, str))))
        requests = [{"ping": True}] + [e for e in events if isinstance(e, dict)]
        broker.stdout = io.StringIO("".join(json.dumps(e) + "\n" for e in requests))
        broker.stdout.buffer = Mock(read1=lambda n: self.read(broker.stdout, n, "broker"))
        adapter.stdout.buffer.read1.side_effect = lambda n: self.read(adapter.stdout, n, "adapter")
        self.remainder = b""

    def read(self, stream, limit, source):
        if self.remainder:
            result, self.remainder = self.remainder, b""
            return result
        line = stream.readline(limit).encode()
        if self.during(source):
            # A terminal line becomes available after select reported only
            # the pipe, while the other half of the same record is in transit.
            self.remainder = line[3:]
            return line[:3]
        return line

    def during(self, source):
        event = self.pending[0] if self.pending else None
        return isinstance(event, tuple) and len(event) == 2 and event[1] == source

    def clock(self):
        return self.stamp * 1_000_000

    def ready(self, readers, _writes, _errors, timeout):
        if len(readers) == 1:
            if self.during("before-send"):
                self.pending.pop(0)
                return readers, [], []
            return [], [], []
        if readers[1] is self.adapter and not self.remainder:
            return [self.adapter], [], []
        event = self.pending.pop(0) if self.pending else None
        if isinstance(event, KeyboardInterrupt):
            raise event
        if isinstance(event, int):
            assert 0 < timeout <= 1
            self.stamp = event
            return [], [], []
        return (readers if isinstance(event, (str, tuple)) else [readers[1]]), [], []

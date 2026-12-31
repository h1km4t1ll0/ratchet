"""Synthetic stdin, adapter and broker readiness for the foreground CLI tests."""

from contextlib import nullcontext
import io
import json
import sys
from unittest.mock import Mock, patch


class Timeline:
    def __init__(self, events, broker, adapter, greeting, replies, exit_code, hello):
        self.pending = list(events)
        self.stamp = 1000
        self.adapter = adapter.stdout
        self.adapter.readline.side_effect = self.response_lines(greeting, replies)
        self.adapter.read.return_value = ""
        adapter.poll.return_value = None
        adapter.wait.return_value = exit_code
        self.delayed = None
        self.interrupt = False
        keys = (e[0] if isinstance(e, tuple) else e for e in events)
        self.terminal = io.StringIO("".join(key + "\n" for key in keys if isinstance(key, str)))
        requests = [hello] + [e for e in events if isinstance(e, (dict, bytes))]
        lines = (e.decode() if isinstance(e, bytes) else json.dumps(e) for e in requests)
        broker.stdout = io.StringIO("".join(line + "\n" for line in lines))
        broker.stdout.buffer = Mock(read1=lambda n: self.read(broker.stdout, n, "broker"))
        adapter.stdout.buffer.read1.side_effect = lambda n: self.read(adapter.stdout, n, "adapter")
        self.remainder = b""

    @staticmethod
    def response_lines(greeting, replies):
        yield greeting + "\n"
        for reply in replies:
            yield json.dumps(reply) + "\n"

    def read(self, stream, limit, source):
        if self.remainder:
            result, self.remainder = self.remainder, b""
            return result
        line = stream.readline(limit).encode()
        if self.during(source + "-vault"):
            self.delayed = self.pending.pop(0)[0]
        if self.during(source):
            # A terminal line becomes available after select reported only
            # the pipe, while the other half of the same record is in transit.
            self.remainder = line[3:]
            return line[:3]
        return line

    def vault_checks(self, runtime):
        if not any(isinstance(e, tuple) and e[1].endswith("-vault") for e in self.pending):
            return nullcontext()
        sys.path.insert(0, str(runtime))
        from browser_vault import ProfileVault
        check = ProfileVault.check

        def delayed(vault):
            # The next check after a complete pipe record still validates the
            # actual fixture vault. Simulate time passing or a queued keystroke.
            check(vault)
            event, self.delayed = self.delayed, None
            if isinstance(event, int):
                self.stamp = event
            elif event is not None:
                self.interrupt = True

        return patch.object(ProfileVault, "check", delayed)

    def during(self, source):
        event = self.pending[0] if self.pending else None
        return isinstance(event, tuple) and len(event) == 2 and event[1] == source

    def clock(self):
        return self.stamp * 1_000_000

    def ready(self, readers, _writes, _errors, timeout):
        if len(readers) == 1:
            if self.interrupt:
                self.interrupt = False
                return readers, [], []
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

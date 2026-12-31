"""Synthetic macOS supervisor replies. Never invoke a process or inspect a real login."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import traceback
from unittest import TestCase
from unittest.mock import call, patch

from runtime.personal import sync_launchctl as transport
from runtime.personal.client import Problem


LABEL = "local.ratchet.sync.0123456789abcdef"
DOMAIN = "gui/617"
TARGET = DOMAIN + "/" + LABEL
ABSENT = f'Could not find service "{LABEL}" in domain for user gui: 617'.encode()
PRIVATE = "synthetic-private-diagnostic"


def result(code=0, out=b"", err=b""):
    return subprocess.CompletedProcess([], code, stdout=out, stderr=err)


class AgentTransport(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.run = stack.enter_context(patch.object(subprocess, "run", autospec=True))
        forbidden = AssertionError("A supervisor test must never start a process.")
        popen = stack.enter_context(patch.object(subprocess, "Popen", side_effect=forbidden))
        self.addCleanup(popen.assert_not_called)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.home = Path(stack.enter_context(TemporaryDirectory(dir=build))) / "Test Home"
        self.path = self.home / "Library" / "LaunchAgents" / (LABEL + ".plist")
        self.get_home = stack.enter_context(patch.object(Path, "home", return_value=self.home))
        stack.enter_context(patch.object(sys, "platform", "darwin"))
        self.uid = stack.enter_context(patch.object(os, "getuid", return_value=617))
        self.euid = stack.enter_context(patch.object(os, "geteuid", return_value=617))
        console = StringIO()
        stack.enter_context(redirect_stdout(console))
        stack.enter_context(redirect_stderr(console))
        self.addCleanup(lambda: self.assertEqual(console.getvalue(), ""))
        self.args = ["/fixture/Python 3/python", "-I", "/fixture/My checkout/sync.py", "sync",
                     "supervised", str(self.home / "My résumé & notes"), "f0" * 16]
        self.actions = [(transport.inspect, LABEL), (transport.bootstrap, self.path), (transport.bootout, self.path)]

    def report(self, state="running", pid="420", *, args=None):
        lines = [TARGET + " = {", "\tactive count = 1", f"\tpath = {self.path}", "\ttype = LaunchAgent",
                 "\tstate = " + state, "", "\tprogram = " + self.args[0], "\targuments = {"]
        lines.extend("\t\t" + value for value in (self.args if args is None else args))
        lines.extend(["\t}", "", "\tenvironment = {", "\t\tOTHER_APP => " + PRIVATE, "\t}"])
        if pid is not None:
            lines.append("\tpid = " + pid)
        lines.extend(["", "\tresource coalition = {", "\t\tid = 377", "\t\tstate = active", "\t}",
                      "\tjetsam coalition = {", "\t\tstate = active", "\t}", "}", ""])
        return "\n".join(lines).encode()

    def refused(self, action, arg):
        with self.assertRaises(Problem) as failure:
            action(arg)
        # A chained OS error or TimeoutExpired can expose the same diagnostics.
        self.assertNotIn(PRIVATE, "".join(traceback.format_exception(failure.exception)))

    def test_exact_print_and_change_targets_in_a_clean_environment(self):
        self.run.side_effect = [result(out=self.report()), result(), result()]
        self.assertEqual(transport.domain(), DOMAIN)
        self.assertEqual(transport.inspect(LABEL),
                         dict(path=str(self.path), args=self.args, state="running", pid=420))
        transport.bootstrap(self.path)
        transport.bootout(self.path)
        options = dict(input=b"", capture_output=True, timeout=5, check=False,
                       env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
        self.assertEqual(self.run.call_args_list, [
            call(["/bin/launchctl", "print", TARGET], **options),
            call(["/bin/launchctl", "bootstrap", DOMAIN, str(self.path)], **options),
            call(["/bin/launchctl", "bootout", DOMAIN, str(self.path)], **options),
        ])

    def test_loaded_job_requires_running_state_and_its_own_pid_to_be_running(self):
        for state, pid in (("not running", None), ("running", None), ("waiting", "337")):
            with self.subTest(state=state, pid=pid):
                # A nested state and pid cannot supply missing service fields.
                raw = self.report(state, pid).replace(b"id = 377", b"id = 377\n\t\tpid = 881")
                self.run.return_value = result(out=raw)
                self.assertEqual(transport.inspect(LABEL), dict(path=str(self.path), args=self.args,
                                                                state="loaded", pid=int(pid) if pid else None))

    def test_distinct_arguments_keep_their_boundaries_for_ownership_checks(self):
        for changed in (self.args + ["extra"], [*self.args[:-2], self.args[-2] + " ", self.args[-1]],
                        [*self.args[:-2], " " + self.args[-2], self.args[-1]], [*self.args[:-1], "01" * 16]):
            with self.subTest(args=changed):
                self.run.return_value = result(out=self.report(args=changed))
                found = transport.inspect(LABEL)
                self.assertEqual(found["args"], changed)
                self.assertNotEqual(found["args"], self.args)
        other = self.home / "Other" / self.path.name
        self.run.return_value = result(out=self.report().replace(bytes(self.path), bytes(other)))
        self.assertEqual(transport.inspect(LABEL)["path"], str(other))

    def test_optional_last_exit_code_is_a_small_number_or_omitted(self):
        for value in ("0", "78", "255", "256", "(never exited)", PRIVATE, "-5", "003", "1.5"):
            raw = self.report("waiting", None).replace(
                b"\tstate = waiting", b"\tstate = waiting\n\tlast exit code = " + value.encode())
            self.run.return_value = result(out=raw)
            found = transport.inspect(LABEL)
            if value in ("0", "78", "255"):
                self.assertEqual(found["lastExitCode"], int(value))
            else:
                self.assertNotIn("lastExitCode", found)
            self.assertNotIn(PRIVATE, repr(found))

    def test_absence_requires_the_exact_service_and_gui_domain(self):
        for code in (3, 113):
            for prefix in (b"", b"Bad request.\n"):
                self.run.return_value = result(code, err=prefix + ABSENT + b"\n")
                self.assertIsNone(transport.inspect(LABEL))
        for reply in (result(1, err=ABSENT), result(3, err=b"No such process"),
                      result(113, err=ABSENT.replace(b"617", b"619")),
                      result(113, err=ABSENT.replace(LABEL.encode(), b"foreign.job")),
                      result(113, err=ABSENT.replace(b"user gui", b"user")),
                      result(113, err=b"Could not find domain for user gui: 617"),
                      result(113, err=ABSENT + b"\nPermission denied\n"),
                      result(113, out=self.report(), err=ABSENT), result(0, err=ABSENT)):
            with self.subTest(reply=reply):
                self.run.return_value = reply
                self.refused(transport.inspect, LABEL)

    def test_nonzero_exit_and_process_errors_never_expose_diagnostics_or_retry(self):
        for action, arg in self.actions:
            for failure in (result(77, self.report(), PRIVATE.encode()), OSError(PRIVATE), ValueError(PRIVATE),
                            subprocess.TimeoutExpired([PRIVATE], 5, output=PRIVATE.encode(), stderr=PRIVATE.encode()),
                            subprocess.CalledProcessError(1, [PRIVATE], stderr=PRIVATE.encode())):
                with self.subTest(action=action, failure=failure):
                    self.run.reset_mock()
                    self.run.side_effect = [failure]
                    self.refused(action, arg)
                    self.run.assert_called_once()

    def test_unrecognized_or_ambiguous_jobs_cannot_be_verified(self):
        raw = self.report()
        path_line = b"\tpath = " + bytes(self.path) + b"\n"
        invalid_reports = {
            "empty": b"",
            "bad utf8": raw.replace(PRIVATE.encode(), b"\xff"),
            "oversized": raw.replace(PRIVATE.encode(), b"x" * 131073),
            "missing outer brace": raw[:-2],
            "concatenated reports": raw + raw,
            "other service": raw.replace(TARGET.encode(), b"gui/617/other"),
            "other domain": raw.replace(DOMAIN.encode(), b"gui/618"),
            "other program": raw.replace(b"program = ", b"program = /other/"),
            "duplicate program": raw.replace(b"program = ", b"program = /other\n\tprogram = "),
            "other type": raw.replace(b"type = LaunchAgent", b"type = LaunchDaemon"),
            "duplicate type": raw.replace(b"type = LaunchAgent", b"type = LaunchDaemon\n\ttype = LaunchAgent"),
            "missing path": raw.replace(path_line, b""),
            "relative path": raw.replace(path_line, b"\tpath = relative.plist\n"),
            "duplicate path": raw.replace(path_line, path_line * 2),
            "nested state only": raw.replace(b"\tstate = running\n", b""),
            "empty state": raw.replace(b"\tstate = running", b"\tstate = "),
            "duplicate state": raw.replace(b"\tstate = running", b"\tstate = running\n\tstate = waiting"),
            "duplicate pid": raw.replace(b"\tpid = 420", b"\tpid = 420\n\tpid = 420"),
            "zero pid": self.report(pid="0"),
            "non-numeric pid": self.report(pid="1x"),
            "negative pid": self.report(pid="-1"),
            "oversized pid": self.report(pid="1" * 11),
            "no args": self.report(args=[]),
            "empty extra arg": self.report(args=self.args + [""]),
            "malformed args": raw.replace(b"\targuments = {", b"\targuments = invalid"),
            "duplicate args": raw.replace(b"\targuments = {", b"\targuments = {\n\t}\n\targuments = {"),
            "unclosed args": raw.replace(b"\t}\n\n\tenvironment", b"\n\tenvironment"),
        }
        for kind, invalid in invalid_reports.items():
            with self.subTest(kind=kind):
                self.run.return_value = result(out=invalid, err=PRIVATE.encode())
                self.refused(transport.inspect, LABEL)

    def test_unsupported_login_never_contacts_a_supervisor(self):
        for platform, uid, euid in (("linux", 617, 617), ("darwin", 0, 0), ("darwin", 617, 0), ("darwin", 617, 619)):
            with self.subTest(platform=platform, uid=uid, euid=euid), patch.object(sys, "platform", platform):
                self.uid.return_value, self.euid.return_value = uid, euid
                for action, arg in self.actions:
                    self.refused(action, arg)
        self.run.assert_not_called()

    def test_labels_plist_names_and_locations_are_not_arbitrary_targets(self):
        for label in (None, b"other", "", LABEL[:-1], LABEL.upper(), LABEL + "\n", LABEL + ".plist",
                      LABEL[:-1] + "g", "--help", TARGET, "system/" + LABEL):
            with self.subTest(label=label):
                self.refused(transport.inspect, label)
        for action in (transport.bootstrap, transport.bootout):
            for path in (None, str(self.path), self.path.with_suffix(".xml"), self.path.with_name("foreign.plist"),
                         self.path.with_name(LABEL.upper() + ".plist"), self.path.parent / "other" / self.path.name,
                         self.home / self.path.name, self.path.parent / ".." / "LaunchAgents" / self.path.name):
                with self.subTest(action=action, path=path):
                    self.refused(action, path)
            for home in (Path("/"), Path("relative"), self.home / ".." / "other"):
                with self.subTest(action=action, home=home):
                    self.get_home.return_value = home
                    self.refused(action, home / "Library" / "LaunchAgents" / self.path.name)
            self.get_home.return_value = self.home
        self.run.assert_not_called()

"""A supervised worker belongs to one reviewed grant and one installation."""

from contextlib import ExitStack
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from runtime.personal import connect_store, sync_agent_identity as agent
from runtime.personal.client import Problem
from runtime.personal.sync_api import config, digest
from runtime.personal.sync_store import Store


INSTANCE = "f1" * 16


class AgentIdentity(TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        self.base = Path(stack.enter_context(TemporaryDirectory(dir=build)))
        self.workspace = self.base / "Test checkout"
        self.workspace.mkdir(mode=0o700)
        self.python = self.base / "python"
        self.python.write_bytes(b"synthetic executable")
        self.python.chmod(0o700)
        stack.enter_context(patch.object(agent, "__file__", str(self.workspace / "runtime/personal/agent.py")))
        stack.enter_context(patch.object(agent.sys, "executable", str(self.python)))
        blocked = AssertionError("Registration must not access the provider or credentials.")
        stack.enter_context(patch("socket.socket", side_effect=blocked))
        stack.enter_context(patch.object(connect_store.connect_keychain, "read", side_effect=blocked))
        self.directory = self.base / "private"
        self.directory.mkdir(mode=0o700)
        self.store = stack.enter_context(Store(self.directory))
        self.cfg = config(dict(tenant="studio", username="tester", port=17341,
                               service="drive", identifier="fixture-folder"))
        self.record = dict(config=self.cfg, account="a" * 64, source="b" * 64, consent=str(uuid4()), running=True)
        self.store.write("config.json", self.cfg)
        self.store.write("grant.json", self.record)

    def enroll(self):
        registration = agent.identity(self.store, self.record, INSTANCE)
        self.assertTrue(agent.validate(registration))
        self.assertFalse(agent.active(self.store, registration, self.record))
        self.store.write("agent.json", registration)
        self.assertTrue(agent.active(self.store, registration, self.record))
        return registration

    def test_published_registration_survives_restart_without_disclosing_the_grant(self):
        registration = self.enroll()
        expected = "local.ratchet.sync." + digest(str(self.workspace), str(self.directory))[:16]
        self.assertEqual(agent.label(self.directory), expected)
        self.assertEqual(registration["label"], expected)
        self.assertEqual(registration["workspace"], str(self.workspace))
        self.assertEqual(registration["python"], str(self.python))
        self.assertEqual(registration["directory"], str(self.directory))
        self.assertEqual(registration["uid"], os.getuid())
        self.assertEqual(registration["instance"], INSTANCE)
        for key, path in (("workspace", self.workspace), ("python", self.python), ("store", self.directory)):
            self.assertEqual(registration[key + "Device"], path.stat().st_dev)
            self.assertEqual(registration[key + "Inode"], path.stat().st_ino)
        self.assertRegex(registration["grant"], "^[a-f0-9]{64}$")
        for value in (self.record["consent"], self.record["source"], self.record["account"],
                      self.cfg["username"], self.cfg["identifier"]):
            self.assertNotIn(value, json.dumps(registration))
        with Store(self.directory) as reopened:
            reordered = dict(reversed(self.record.items()))
            reopened.write("grant.json", reordered)
            self.assertTrue(agent.active(reopened, reopened.read("agent.json"), reordered))

    def test_old_instances_and_missing_or_bad_records_cannot_run(self):
        initial = self.enroll()
        replacement = agent.identity(self.store, self.record, "02" * 16)
        self.assertFalse(agent.active(self.store, replacement, self.record))
        self.store.write("agent.json", replacement)
        self.assertFalse(agent.active(self.store, initial, self.record))
        self.assertTrue(agent.active(self.store, replacement, self.record))
        self.store.delete("agent.json")
        self.assertFalse(agent.active(self.store, replacement, self.record))
        self.store.write("agent.json", replacement)
        (self.directory / "agent.json").chmod(0o644)
        self.assertFalse(agent.active(self.store, replacement, self.record))

    def test_strict_schema_including_boolean_integer_confusion(self):
        reg = self.enroll()
        malformed = [None, [], {}, dict(reg, extra=True)]
        malformed.extend({k: v for k, v in reg.items() if k != key} for key in reg)
        for key, values in (("instance", (None, "z" * 32, "0" * 31, INSTANCE.upper(), INSTANCE + "\n")),
                            ("grant", (False, "x" * 64)), ("label", (None, "local.ratchet.sync." + "0" * 16)),
                            ("directory", ("/", "relative", "/a/../b", "/a//b", "//name", "/a\0", "/a\n")),
                            ("workspace", ("/a/.", False)), ("python", ("", None)),
                            ("storeInode", (0, 1.0, False)), ("uid", (-1, 2**32, True)),
                            ("pythonSize", (1.5, 2**64)), ("pythonMtime", (-1, True))):
            malformed.extend(dict(reg, **{key: value}) for value in values)
        for altered in malformed:
            with self.subTest(altered=altered):
                self.assertFalse(agent.validate(altered))
                self.assertFalse(agent.active(self.store, altered, self.record))
        # Python considers int and equal-valued float fields equal. A fresh
        # on-disk read must independently enforce the schema.
        self.store.write("agent.json", dict(reg, uid=float(reg["uid"])))
        self.assertFalse(agent.active(self.store, reg, self.record))

    def test_changed_grant_source_account_or_consent_never_inherits_a_job(self):
        reg = self.enroll()
        for change in (dict(consent=str(uuid4())), dict(source="c" * 64), dict(account="d" * 64),
                       dict(running=False), dict(config=dict(self.cfg, port=19777)),
                       dict(config=dict(self.cfg, username="other")), dict(config=dict(self.cfg, interval=300))):
            changed = dict(self.record, **change)
            self.store.write("grant.json", changed)
            self.store.write("config.json", changed["config"])
            self.assertFalse(agent.active(self.store, reg, self.record))
            self.assertFalse(agent.active(self.store, reg, changed))
        self.store.delete("grant.json")
        self.assertFalse(agent.active(self.store, reg, self.record))
        self.assertFalse(agent.active(self.store, reg, None))

    def test_registration_is_not_validated_against_an_equal_but_mistyped_snapshot(self):
        reg = self.enroll()
        bad = dict(self.record, config=dict(self.cfg, interval=float(self.cfg["interval"])))
        self.assertFalse(agent.active(self.store, reg, bad))

    def test_replacement_during_registration_read_aborts_before_activation(self):
        reg = self.enroll()
        read = self.store.read

        def changed(name, **kwargs):
            result = read(name, **kwargs)
            if name == "agent.json":
                self.store.write("grant.json", dict(self.record, consent=str(uuid4())))
            return result

        with patch.object(self.store, "read", side_effect=changed):
            self.assertFalse(agent.active(self.store, reg, self.record))

    def test_changed_local_config_and_browser_binding_are_rejected_without_keychain(self):
        bound = dict(backend="keychain", account=self.record["account"], source=self.record["source"], nonce="9" * 64)
        bound["binding"] = connect_store._binding(self.directory, self.cfg, bound)
        self.store.write("connection.json", bound)
        self.record["binding"] = bound["binding"]
        self.store.write("grant.json", self.record)
        reg = self.enroll()
        self.assertNotIn(bound["binding"], json.dumps(reg))
        self.store.write("config.json", dict(self.cfg, tenant="elsewhere"))
        self.assertFalse(agent.active(self.store, reg, self.record))
        self.store.write("config.json", self.cfg)
        changed = dict(bound, nonce="8" * 64)
        changed["binding"] = connect_store._binding(self.directory, self.cfg, changed)
        self.store.write("connection.json", changed)
        renewed = dict(self.record, binding=changed["binding"])
        self.store.write("grant.json", renewed)
        self.assertFalse(agent.active(self.store, reg, renewed))
        self.store.delete("connection.json")
        with self.assertRaises(Problem):
            agent.identity(self.store, renewed, INSTANCE)

    def test_copied_private_directory_or_replacement_at_same_path_never_matches(self):
        reg = self.enroll()
        moved = self.base / "moved"
        self.directory.rename(moved)
        self.directory.mkdir(mode=0o700)
        self.assertFalse(agent.active(self.store, reg, self.record))
        with Store(moved) as other:
            self.assertFalse(agent.active(other, reg, self.record))
        with Store(self.directory) as replacement:
            for name in ("config.json", "grant.json", "agent.json"):
                replacement.write(name, self.store.read(name))
            self.assertFalse(agent.active(replacement, reg, self.record))

    def test_interpreter_and_checkout_replacements_leave_registration_removable(self):
        reg = self.enroll()
        for path in (self.workspace, self.python):
            moved = self.base / "old"
            path.rename(moved)
            self.assertTrue(agent.validate(reg))
            self.assertFalse(agent.active(self.store, reg, self.record))
            if path == self.workspace:
                path.mkdir(mode=0o700)
                self.assertFalse(agent.active(self.store, reg, self.record))
                path.rmdir()
            else:
                path.write_bytes(moved.read_bytes())
                path.chmod(0o700)
                self.assertFalse(agent.active(self.store, reg, self.record))
                path.unlink()
            moved.rename(path)

    def test_altered_interpreter_foreign_checkout_or_uid_fails_closed(self):
        reg = self.enroll()
        elsewhere = self.base / "other"
        elsewhere.mkdir(mode=0o700)
        with patch.object(agent, "__file__", str(elsewhere / "runtime/personal/agent.py")):
            self.assertFalse(agent.active(self.store, reg, self.record))
        with patch.object(agent.os, "getuid", return_value=os.getuid() + 1):
            self.assertFalse(agent.active(self.store, reg, self.record))
        alternate = self.base / "alias"
        alternate.symlink_to(self.python)
        with patch.object(agent.sys, "executable", str(alternate)):
            self.assertFalse(agent.active(self.store, reg, self.record))
        self.python.write_bytes(b"changed")
        self.assertFalse(agent.active(self.store, reg, self.record))

    def test_unsafe_installation_or_ambiguous_interpreter_is_not_eligible(self):
        for path, mode in ((self.workspace, 0o777), (self.workspace, 0o770),
                           (self.python, 0o777), (self.python, 0o600)):
            with self.subTest(path=path, mode=mode):
                path.chmod(mode)
                with self.assertRaises(Problem):
                    agent.identity(self.store, self.record, INSTANCE)
                path.chmod(0o700)
        with patch.object(agent.sys, "executable", "python3"):
            with self.assertRaises(Problem):
                agent.identity(self.store, self.record, INSTANCE)
        with patch.object(agent.os, "geteuid", return_value=os.getuid() + 1):
            with self.assertRaises(Problem):
                agent.identity(self.store, self.record, INSTANCE)

    def test_system_framework_interpreter_may_be_writable_by_wheel_only(self):
        from types import SimpleNamespace
        import stat

        original = os.stat
        info = original(self.python)

        def metadata(path, *args, **kwargs):
            if path != str(self.python):
                return original(path, *args, **kwargs)
            return SimpleNamespace(st_uid=0, st_gid=gid, st_mode=stat.S_IFREG | 0o775,
                                   st_dev=info.st_dev, st_ino=info.st_ino, st_size=info.st_size,
                                   st_ctime_ns=info.st_ctime_ns, st_mtime_ns=info.st_mtime_ns)

        with patch.object(agent.os, "stat", side_effect=metadata):
            gid = 0
            reg = self.enroll()
            gid = 123
            self.assertFalse(agent.active(self.store, reg, self.record))

    def test_registration_requires_an_enabled_live_exact_grant_and_safe_instance(self):
        invalid = [None, {}, dict(self.record, running=False), dict(self.record, consent=str(uuid4()))]
        for record in invalid:
            with self.assertRaises(Problem):
                agent.identity(self.store, record, INSTANCE)
        for instance in ("", "a" * 31, "M" * 32, self.record["consent"], True, None):
            with self.assertRaises(Problem):
                agent.identity(self.store, self.record, instance)
        self.assertIsNone(self.store.read("agent.json", optional=True))

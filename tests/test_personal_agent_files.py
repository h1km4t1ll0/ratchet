"""Private per-user LaunchAgent files in a synthetic home. No supervisor calls."""

from pathlib import Path
import os
import stat
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from runtime.personal.client import Problem
from runtime.personal.sync_agent_files import AgentFile


LABEL = "local.ratchet.sync.0123456789abcdef"
DATA = b"<plist><dict/></plist>\n"


class AgentFiles(TestCase):
    def setUp(self):
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        temp = TemporaryDirectory(dir=build)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.home = self.root / "private-home"
        self.home.mkdir(mode=0o700)
        home = patch.object(Path, "home", return_value=self.home)
        self.addCleanup(home.stop)
        self.mock_home = home.start()
        self.library = self.home / "Library"
        self.folder = self.library / "LaunchAgents"
        self.path = self.folder / (LABEL + ".plist")

    def test_read_without_install_is_side_effect_free(self):
        for depth in (self.home, self.library, self.folder):
            depth.mkdir(exist_ok=True, mode=0o755)
            with (patch("os.mkdir", side_effect=AssertionError("Unexpected creation")),
                  patch("fcntl.flock", side_effect=AssertionError("Unexpected lock")), AgentFile(LABEL) as agent):
                self.assertEqual(agent.path, self.path)
                self.assertIsNone(agent.read())
                agent.recheck()
                with self.assertRaises(Problem):
                    agent.create(DATA)
            self.assertEqual(list(depth.iterdir()), [])

    def test_install_exclusive_restart_exact_removal_and_fsync(self):
        calls = []
        sync = os.fsync

        def flush(fd):
            calls.append(stat.S_IFMT(os.fstat(fd).st_mode))
            sync(fd)

        with AgentFile(LABEL, create=True) as agent, patch("os.fsync", side_effect=flush):
            self.assertIsNone(agent.read())
            agent.create(DATA)
            self.assertEqual(calls, [stat.S_IFREG, stat.S_IFDIR])
            self.assertEqual(self.path.stat().st_mode, stat.S_IFREG | 0o600)
            self.assertEqual(self.path.stat().st_nlink, 1)
            for data in (DATA, b"other"):
                with self.assertRaises(Problem):
                    agent.create(data)
                self.assertEqual(agent.read(), DATA)
            self.assertEqual(list(self.folder.iterdir()), [self.path])
        with AgentFile(LABEL) as reopened:
            self.assertEqual(reopened.read(), DATA)
        with AgentFile(LABEL, create=True) as writer:
            with self.assertRaises(Problem):
                writer.remove(DATA.rstrip())
            self.assertEqual(writer.read(), DATA)
            calls.clear()
            with patch("os.fsync", side_effect=flush):
                writer.remove(DATA)
            self.assertEqual(calls, [stat.S_IFDIR])
            self.assertIsNone(writer.read())
            with self.assertRaises(Problem):
                writer.remove(DATA)
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_label_home_and_closed_handle_rejected(self):
        for label in (None, "other." + LABEL, LABEL + ".plist", LABEL + "\n", LABEL[:-1], LABEL.upper(),
                      LABEL[:-1] + "g", "../" + LABEL):
            with self.subTest(label=label), self.assertRaises(Problem), AgentFile(label, create=True):
                self.fail()
        agent = AgentFile(LABEL)
        with agent:
            with self.assertRaises(Problem), agent:
                self.fail()
        for operation in (agent.read, agent.recheck):
            with self.assertRaises(Problem):
                operation()
        for invalid in (Path("relative"), self.home / ".." / self.home.name, Path("/"),
                        self.home / "control\ncharacter", self.home / "direction\u202eoverride"):
            self.mock_home.return_value = invalid
            with self.assertRaises(Problem), AgentFile(LABEL):
                self.fail()

    def test_symlinks_in_home_ancestors_and_managed_directories_never_followed(self):
        alias = self.root / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        self.mock_home.return_value = alias / self.home.name
        with self.assertRaises(Problem), AgentFile(LABEL, create=True):
            self.fail()
        self.mock_home.return_value = self.home
        destination = self.root / "elsewhere"
        destination.mkdir(mode=0o700)
        self.home.rmdir()
        for path in (self.home, self.library, self.folder):
            path.symlink_to(destination, target_is_directory=True)
            for create in (False, True):
                with self.assertRaises(Problem), AgentFile(LABEL, create=create):
                    self.fail()
            path.unlink()
            path.mkdir(mode=0o755)
        self.assertEqual(list(destination.iterdir()), [])

    def test_owned_directories_must_not_allow_writes_by_other_users(self):
        self.folder.mkdir(parents=True)
        for path in (self.home, self.library, self.folder):
            for mode in (0o775, 0o757):
                path.chmod(mode)
                with self.assertRaises(Problem), AgentFile(LABEL, create=True):
                    self.fail()
            path.chmod(0o755)
        with patch("os.getuid", return_value=-1), self.assertRaises(Problem), AgentFile(LABEL):
            self.fail()
        with AgentFile(LABEL) as agent:
            self.assertIsNone(agent.read())

    def test_stale_tree_or_changed_permissions_rejected_before_use(self):
        with AgentFile(LABEL) as absent:
            self.folder.mkdir(parents=True)
            with self.assertRaises(Problem):
                absent.recheck()
        with AgentFile(LABEL, create=True) as agent:
            self.library.chmod(0o777)
            with self.assertRaises(Problem):
                agent.create(DATA)
            self.library.chmod(0o755)
            agent.create(DATA)
            moved = self.folder.rename(self.library / "moved")
            self.folder.mkdir()
            for operation in (agent.recheck, agent.read, lambda: agent.remove(DATA), lambda: agent.create(DATA)):
                with self.assertRaises(Problem):
                    operation()
            self.assertEqual((moved / self.path.name).read_bytes(), DATA)
            self.assertEqual(list(self.folder.iterdir()), [])

    def test_unsafe_plist_refused_without_touching_other_files(self):
        target = self.root / "another"
        target.write_bytes(DATA)
        target.chmod(0o600)
        with AgentFile(LABEL, create=True) as agent:
            for create in (lambda: self.path.symlink_to(target), lambda: os.link(target, self.path),
                           lambda: os.mkfifo(self.path, 0o600), lambda: self.path.mkdir(),
                           lambda: (self.path.write_bytes(DATA), self.path.chmod(0o640))):
                create()
                for operation in (agent.read, lambda: agent.remove(DATA), lambda: agent.create(DATA)):
                    with self.assertRaises(Problem):
                        operation()
                if self.path.is_dir():
                    self.path.rmdir()
                else:
                    self.path.unlink()
                self.assertEqual(target.read_bytes(), DATA)

    def test_failed_write_never_publishes_and_redacts_underlying_error(self):
        with AgentFile(LABEL, create=True) as agent:
            for data in (None, "", b"", b"x" * 100000):
                with self.assertRaises(Problem):
                    agent.create(data)
            with patch("os.fsync", side_effect=OSError("private-marker")), self.assertRaises(Problem) as failure:
                agent.create(DATA)
            self.assertNotIn("private-marker", str(failure.exception))
            self.assertEqual(list(self.folder.iterdir()), [])

    def test_late_collision_at_publication_preserves_unrelated_file(self):
        publish = os.link

        def collide(*args, **kwargs):
            self.path.write_bytes(b"other-job")
            self.path.chmod(0o600)
            return publish(*args, **kwargs)

        with AgentFile(LABEL, create=True) as agent:
            with patch("os.link", side_effect=collide), self.assertRaises(Problem):
                agent.create(DATA)
            self.assertEqual(agent.read(), b"other-job")
            self.assertEqual(list(self.folder.iterdir()), [self.path])

    def test_changed_file_after_comparison_is_not_removed(self):
        with AgentFile(LABEL, create=True) as agent:
            agent.create(DATA)
            read = agent._read

            def swapped():
                snapshot = read()
                self.path.rename(self.root / "prior")
                self.path.write_bytes(DATA)
                self.path.chmod(0o600)
                return snapshot

            with patch.object(agent, "_read", side_effect=swapped), self.assertRaises(Problem):
                agent.remove(DATA)
            self.assertEqual(self.path.read_bytes(), DATA)

    def test_wrong_owner_or_oversized_file_rejected_even_with_safe_mode(self):
        inspect = os.stat

        def other_owner(name, *args, **kwargs):
            info = inspect(name, *args, **kwargs)
            if name == self.path.name:
                fields = list(info)
                fields[stat.ST_UID] += 1
                return os.stat_result(fields)
            return info

        with AgentFile(LABEL, create=True) as agent:
            agent.create(DATA)
            with patch("os.stat", side_effect=other_owner):
                for operation in (agent.read, lambda: agent.remove(DATA)):
                    with self.assertRaises(Problem):
                        operation()
            self.assertEqual(self.path.read_bytes(), DATA)
            self.path.write_bytes(b"x" * 100000)
            with self.assertRaises(Problem):
                agent.read()

    def test_ctime_only_movement_rechecks_bytes_once_then_requires_stability(self):
        inspect = os.stat

        def drift(name, *args, **kwargs):
            info = inspect(name, *args, **kwargs)
            if name == self.path.name and (continuous or not changed):
                changed.append(True)
                fields = {k: getattr(info, k) for k in dir(info) if k.startswith("st_")}
                return SimpleNamespace(**dict(fields, st_ctime_ns=info.st_ctime_ns - 1))
            return info

        with AgentFile(LABEL, create=True) as agent:
            agent.create(DATA)
            for continuous in (False, True):
                changed = []
                with patch("os.stat", side_effect=drift), patch("os.fdopen", wraps=os.fdopen) as opened:
                    if continuous:
                        with self.assertRaises(Problem):
                            agent.remove(DATA)
                    else:
                        self.assertEqual(agent.read(), DATA)
                    self.assertEqual(opened.call_count, 2)
                self.assertEqual(self.path.read_bytes(), DATA)
            continuous, changed = False, []
            with patch("os.stat", side_effect=drift):
                agent.remove(DATA)
            self.assertFalse(self.path.exists())

    def test_same_size_in_place_change_with_restored_mtime_blocks_removal(self):
        with AgentFile(LABEL, create=True) as agent:
            agent.create(DATA)
            read = agent._read
            replacement = b"!" * len(DATA)
            original = self.path.stat()

            def rewrite():
                snapshot = read()
                if self.path.read_bytes() == DATA:
                    self.path.write_bytes(replacement)
                    os.utime(self.path, ns=(original.st_atime_ns, original.st_mtime_ns))
                return snapshot

            with patch.object(agent, "_read", side_effect=rewrite), self.assertRaises(Problem):
                agent.remove(DATA)
            self.assertEqual(self.path.read_bytes(), replacement)
            self.assertEqual(self.path.stat().st_ino, original.st_ino)
            self.assertEqual(self.path.stat().st_mtime_ns, original.st_mtime_ns)

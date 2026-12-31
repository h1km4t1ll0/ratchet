"""A local source hint offers read-only commands without executing them."""

from contextlib import ExitStack, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from runtime.personal import sync
from runtime.personal.sync_api import config
from runtime.personal.sync_store import Store


HINT = "a1b2c3d4"
LABEL = "Possible local match. Check the directory before running this read-only status command."
STATUS = './ratchet personal sync status "$HOME/.ratchet-sync-work"'
PREVIEW = './ratchet personal sync background preview "$HOME/.ratchet-sync-work"'
JOB = './ratchet personal sync background status "$HOME/.ratchet-sync-work"'


class LocateBackground(TestCase):
    def setUp(self):
        build = Path(__file__).resolve().parents[1] / "build"
        build.mkdir(exist_ok=True)
        temporary = TemporaryDirectory(dir=build)
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.consent = str(uuid4())

    def seed(self, name="work", source=HINT + "a" * 56):
        folder = self.home / (".ratchet-sync-" + name)
        folder.mkdir(mode=0o700)
        settings = config(dict(tenant="studio", username="individual", port=17341,
                               service="drive", identifier="private-folder"))
        with Store(folder) as store:
            store.write("config.json", settings)
            store.write("grant.json", dict(config=settings, account="c" * 64, source=source,
                                           consent=self.consent, running=True))
            store.write("provider.json", dict(token="fixture-secret"))
        return folder

    def snapshot(self):
        return {p: (p.lstat().st_ino, p.lstat().st_mtime_ns) for p in self.home.rglob("*")}

    def locate(self, platform="darwin", expected=0):
        before = self.snapshot()
        out = StringIO()
        with ExitStack() as stack:
            stack.enter_context(patch.object(Path, "home", return_value=self.home))
            stack.enter_context(patch("sys.platform", platform))
            reads = stack.enter_context(patch.object(Store, "read", autospec=True, side_effect=Store.read))
            blocked = [stack.enter_context(patch(target, side_effect=AssertionError("Unexpected call")))
                       for target in ("subprocess.run", "subprocess.Popen", "socket.socket",
                                      "runtime.personal.connect_keychain._item", "runtime.personal.sync.status",
                                      "runtime.personal.sync_background.manage", "runtime.personal.sync_store.Store.write",
                                      "runtime.personal.sync_store.Store.delete")]
            stack.enter_context(redirect_stdout(out))
            stack.enter_context(redirect_stderr(out))
            code = sync.main(["locate", HINT])
        for stub in blocked:
            stub.assert_not_called()
        for call in reads.call_args_list:
            self.assertIn(call.args[1], ("grant.json", "config.json"))
        self.assertEqual(self.snapshot(), before)
        text = out.getvalue()
        self.assertEqual(code, expected, text)
        self.assertNotIn("Sync failed", text)
        for hidden in (str(self.home), self.consent, "fixture-secret", "private-folder",
                       HINT + "a" * 56, "individual", "studio", "c" * 64):
            self.assertNotIn(hidden, text)
        return text

    def test_darwin_offers_only_inspection_commands_for_the_unique_match(self):
        self.seed()
        self.seed("other", "f" * 64)
        self.seed("unsafe$(fixture)")
        lines = self.locate().splitlines()
        self.assertEqual(lines[:2], [LABEL, STATUS])
        commands = [line for line in lines if "./ratchet" in line]
        self.assertEqual(commands, [STATUS, PREVIEW, JOB])
        for command, keyword in ((PREVIEW, "preview"), (JOB, "status")):
            label = lines[lines.index(command) - 1].lower()
            self.assertIn("macos", label)
            self.assertIn(keyword, label)

    def test_linux_status_output_is_unchanged(self):
        self.seed()
        self.assertEqual(self.locate("linux").splitlines(), [LABEL, STATUS])

    def test_an_ambiguous_hint_never_suggests_a_command(self):
        self.seed()
        self.seed("other", HINT + "b" * 56)
        text = self.locate(expected=1)
        self.assertIn("More than one", text)
        self.assertNotIn("./ratchet", text)
        self.assertNotIn(".ratchet-sync-", text)

    def test_untrusted_folders_never_become_command_arguments(self):
        unsafe = self.seed('work"\n$(fixture)')
        (self.home / ".ratchet-sync-work").symlink_to(unsafe, target_is_directory=True)
        self.seed("shared").chmod(0o755)
        text = self.locate(expected=1)
        self.assertIn("No matching grant", text)
        self.assertNotIn("fixture", text)
        self.assertNotIn("./ratchet", text)
        self.assertNotIn(".ratchet-sync-", text)

    def test_changed_destination_suppresses_every_command(self):
        with Store(self.seed()) as store:
            store.write("config.json", dict(store.read("config.json"), tenant="different"))
        self.assertNotIn("./ratchet", self.locate(expected=1))

    def test_replaced_grant_after_enumeration_is_not_advertised(self):
        with Store(self.seed()) as store:
            original = store.read("grant.json")
        current = dict(original, consent=str(uuid4()))
        with patch("runtime.personal.sync_locate.grant", side_effect=[original, current]):
            self.assertNotIn("./ratchet", self.locate(expected=1))

    def test_replaced_directory_with_the_same_grant_is_not_advertised(self):
        original = self.seed()
        replacement = self.seed("copy").rename(self.home / "replacement")
        with patch("runtime.personal.sync_locate.Store", side_effect=[Store(original), Store(replacement)]):
            self.assertNotIn("./ratchet", self.locate(expected=1))

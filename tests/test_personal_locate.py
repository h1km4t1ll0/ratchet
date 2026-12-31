"""An inbox hint helps find a local status command, never grants access."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4

from runtime.personal import sync
from runtime.personal.sync_api import config
from runtime.personal.sync_store import Store


class LocateLocal(TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name).resolve()
        self.source = "abbafeed" + "f" * 56
        self.secret = str(uuid4())

    def seed(self, name="work", source=None):
        directory = self.home / (".ratchet-sync-" + name)
        directory.mkdir(mode=0o700)
        settings = config(dict(tenant="studio", username="individual", port=17341,
                               service="github", identifier="fixture/secret"))
        with Store(directory) as store:
            store.write("config.json", settings)
            store.write("provider.json", {"token": self.secret})
            store.write("grant.json", dict(account="d" * 64, config=settings, source=source or self.source,
                                           running=True, consent=self.secret))
        return directory

    def lookup(self, hint="abbafeed"):
        output = StringIO()
        original = Store.read
        def read_metadata(store, name, **options):
            self.assertIn(name, {"config.json", "grant.json"})
            return original(store, name, **options)
        with (patch.object(Path, "home", return_value=self.home), patch.object(Store, "read", read_metadata),
              patch("runtime.personal.sync.status") as status, patch("socket.socket") as network,
              redirect_stdout(output), redirect_stderr(output)):
            code = sync.main(["locate", hint])
        status.assert_not_called()
        network.assert_not_called()
        text = output.getvalue()
        for value in (self.secret, "individual", "studio", self.source, "fixture/secret", str(self.home)):
            self.assertNotIn(value, text)
        return code, text

    def test_only_a_status_command_for_the_matching_private_directory(self):
        target = self.seed()
        self.seed("unrelated", "1" * 64)
        self.seed("unsafe$(whoami)")
        contents = {p: p.read_bytes() for p in target.iterdir()}
        code, text = self.lookup()
        self.assertEqual(code, 0)
        self.assertIn('./ratchet personal sync status "$HOME/.ratchet-sync-work"', text)
        self.assertNotIn("unrelated", text)
        self.assertNotIn("unsafe", text)
        self.assertEqual(contents, {p: p.read_bytes() for p in target.iterdir()})

    def test_a_hint_is_not_a_unique_identifier(self):
        self.seed()
        self.seed("other", "abbafeed" + "1" * 56)
        code, text = self.lookup()
        self.assertEqual(code, 1)
        self.assertNotIn(".ratchet-sync-work", text)
        self.assertNotIn("sync status", text)

    def test_unavailable_stores_unsafe_paths_and_noncanonical_hints(self):
        target = self.seed("work")
        target.chmod(0o755)
        self.assertEqual(self.lookup()[0], 1)
        target.chmod(0o700)
        target.rename(self.home / "elsewhere")
        target.symlink_to(self.home / "elsewhere", target_is_directory=True)
        for hint in ("abbafeed", "ABBAFEED", "123", "../", "deadbeef ", "00000000"):
            code, text = self.lookup(hint)
            self.assertEqual(code, 1)
            self.assertNotIn("sync status", text)

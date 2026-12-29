"""Use disposable local repositories to test the protected draft checkout."""

import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch


MODULE = Path(__file__).resolve().parents[1] / "runtime/develop/checkout.py"
spec = importlib.util.spec_from_file_location("develop_checkout", MODULE)
checkout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checkout)
Checkout = checkout.Checkout

MAIN = "src/main.rt"
OTHER = "src/tasks/plan.rt"
ORIGINAL = "first café\nsecond\nthird\n"


def git(repo, *args):
    env = dict(PATH=os.defpath, LC_ALL="C", GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
               GIT_ALLOW_PROTOCOL="file", GIT_TERMINAL_PROMPT="0")
    return subprocess.check_output(
        ["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
         "-c", "core.hooksPath=/dev/null", *args], cwd=repo, env=env, timeout=15, stderr=subprocess.PIPE
    ).decode().strip()


def edit(old="second", replacement="updated", path=MAIN):
    return {"path": path, "old": old, "input": replacement}


class ProtectedCheckout(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        git(self.root, "init", "-q", "--template=", "-b", "main")
        for path, text in {
            MAIN: ORIGINAL, OTHER: "ababa\n", "tests/check.py": "fixture\n",
            ".gitignore": "/build/\n*.ignored\n", "README.md": "first\n",
        }.items():
            file = self.root / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(text)
        git(self.root, "add", ".")
        git(self.root, "commit", "-qm", "Initial fixture")
        (self.root / "README.md").write_text("committed\n")
        git(self.root, "commit", "-qam", "Second fixture")
        self.head = git(self.root, "rev-parse", "HEAD")
        self.run = self.root / "build" / "develop" / "test-001"
        self.run.mkdir(parents=True)

    def test_patch_counts_use_the_reviewed_bytes_and_requested_order(self):
        candidate = Checkout(self.root, self.run, [OTHER, MAIN])
        candidate.apply([edit(replacement="+++ looks like a header\n--- also code")])
        approved = candidate.diff()
        def measure():
            return checkout.line_counts(candidate.path, candidate.base, candidate.files, approved)
        self.assertEqual(measure(), [[0, 0], [2, 1]])
        self.assertEqual(candidate.diff(), approved)
        candidate.apply([edit("ababa", "changed", OTHER)])
        self.assertIsNone(measure())
        approved = candidate.diff()
        self.assertEqual(measure(), [[1, 1], [2, 1]])
        self.assertIsNone(checkout.line_counts(candidate.path, candidate.base, [MAIN], approved))

    def test_exact_head_and_fetchable_branch_leave_the_dirty_source_untouched(self):
        git(self.root, "remote", "add", "origin", "https://dummy:private@host.invalid/repo")
        (self.root / MAIN).write_text("uncommitted source\n")
        git(self.root, "add", MAIN)
        (self.root / "private.ignored").write_text("local secret")
        candidate = Checkout(self.root, self.run, [MAIN, OTHER])
        self.assertEqual(candidate.path, self.run / "checkout")
        self.assertEqual(candidate.base, self.head)
        self.assertEqual(candidate.branch, "hex/test-001")
        self.assertEqual(candidate.files, [MAIN, OTHER])
        self.assertEqual(candidate.sources(), {MAIN: ORIGINAL, OTHER: "ababa\n"})
        self.assertEqual((candidate.path / "README.md").read_text(), "committed\n")
        self.assertFalse((candidate.path / "private.ignored").exists())
        self.assertFalse((candidate.path / ".git/objects/info/alternates").exists())
        self.assertEqual(git(candidate.path, "remote"), "")
        self.assertNotIn("private", (candidate.path / ".git/config").read_text())
        self.assertEqual(git(candidate.path, "branch", "--show-current"), candidate.branch)
        self.assertEqual(git(candidate.path, "status", "--porcelain"), "")
        self.assertEqual(candidate.diff(), "")
        candidate.apply([edit("third", "雪"), edit("first", "start"), edit("aba\n", "end\n", OTHER)])
        self.assertEqual(candidate.sources(), {MAIN: "start café\nsecond\n雪\n", OTHER: "abend\n"})
        diff = candidate.diff()
        self.assertIn("diff --git a/src/main.rt b/src/main.rt", diff)
        self.assertIn("-third\n+雪", diff)
        self.assertNotIn("uncommitted", diff)
        tip = candidate.commit("Update the phase names")
        self.assertEqual(git(candidate.path, "rev-parse", "HEAD"), tip)
        self.assertEqual(git(candidate.path, "rev-parse", "HEAD^"), self.head)
        self.assertEqual(git(candidate.path, "status", "--porcelain"), "")
        self.assertEqual(git(self.root, "rev-parse", "HEAD"), self.head)
        self.assertEqual(git(self.root, "show", ":" + MAIN), "uncommitted source")
        self.assertEqual(git(self.root, "branch", "--list", candidate.branch), "")
        self.assertFalse((self.root / ".git/objects" / tip[:2] / tip[2:]).exists())
        # A host reviewer can fetch the isolated branch from a local path.
        git(self.root, "fetch", "-q", str(candidate.path), "refs/heads/" + candidate.branch)
        self.assertEqual(git(self.root, "rev-parse", "FETCH_HEAD"), tip)
        self.assertEqual(git(self.root, "show", "FETCH_HEAD:" + OTHER), "abend")
        self.assertEqual(git(self.root, "rev-parse", "--is-shallow-repository"), "false")

    def test_invalid_requests_never_expose_unselected_files(self):
        for item in ("src/keys/credentials.rt", "src/secrets.rt", "tests/check.rt"):
            (self.root / item).parent.mkdir(exist_ok=True)
            (self.root / item).write_text("private\n")
        git(self.root, "add", "src", "tests")
        git(self.root, "commit", "-qm", "Restricted locations")
        for files in ([], [MAIN, MAIN], ["/" + MAIN], ["src/../tests/secret.rt"], ["src//main.rt"],
                      ["src/.git/config.rt"], ["src/keys/credentials.rt"], ["src/secrets.rt"],
                      ["src/main.rt\x00"], ["tests/check.rt"], ["src/missing.rt"], [MAIN, 42]):
            with self.subTest(files=files), self.assertRaises(ValueError):
                Checkout(self.root, self.run, files)
        self.assertEqual(list(self.run.iterdir()), [])

    def test_selected_file_cannot_expose_private_key_material(self):
        (self.root / MAIN).write_text("-----BEGIN OPENSSH PRIVATE KEY-----\nfixture\n")
        git(self.root, "commit", "-qam", "Private material")
        with self.assertRaises(ValueError):
            Checkout(self.root, self.run, [MAIN])
        self.assertEqual(list(self.run.iterdir()), [])

    def test_allowlist_and_source_results_are_snapshots(self):
        allowed = [MAIN]
        candidate = Checkout(self.root, self.run, allowed)
        allowed.append(OTHER)
        candidate.files.append(OTHER)
        candidate.sources()[OTHER] = "unknown"
        with self.assertRaises(ValueError):
            candidate.apply([edit("ababa", "changed", OTHER)])
        self.assertEqual(candidate.sources(), {MAIN: ORIGINAL})

    def test_cannot_reuse_a_run_or_follow_a_link_to_another_checkout(self):
        (self.run / "checkout").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            Checkout(self.root, self.run, [MAIN])
        self.assertEqual((self.root / MAIN).read_text(), ORIGINAL)
        (self.run / "checkout").unlink()
        Checkout(self.root, self.run, [MAIN])
        with self.assertRaises(ValueError):
            Checkout(self.root, self.run, [MAIN])

    def test_tracked_links_are_rejected_before_materialization(self):
        (self.root / "src/link.rt").symlink_to("../README.md")
        git(self.root, "add", "src/link.rt")
        git(self.root, "commit", "-qm", "Unsafe fixture")
        with self.assertRaises(ValueError):
            Checkout(self.root, self.run, [MAIN])
        self.assertEqual(list(self.run.iterdir()), [])

    def test_ambiguous_overlapping_or_out_of_scope_edits_are_atomic(self):
        candidate = Checkout(self.root, self.run, [MAIN, OTHER])
        for edits in (
            [], [edit(), edit("missing")], [edit(), edit("first", "changed", "tests/check.py")],
            [edit(), edit("aba", "changed", OTHER)], [edit("second"), edit("cond")],
            [edit(), edit("updated", "chained")], [edit("")], [edit(replacement="second")],
            [edit(replacement="bad\x00text")], [edit(replacement="x" * 1000000)],
            [dict(edit(), tool="write")], [edit(path="../src/main.rt")], [None],
        ):
            with self.subTest(count=len(edits)), self.assertRaises(ValueError):
                candidate.apply(edits)
            self.assertEqual(candidate.sources(), {MAIN: ORIGINAL, OTHER: "ababa\n"})
        with self.assertRaises(ValueError):
            candidate.commit("No changes")

    def test_failed_install_rolls_back_earlier_replacements(self):
        candidate = Checkout(self.root, self.run, [MAIN, OTHER])
        replace = os.replace
        calls = 0

        def fail_second(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise OSError("fixture disk failure")
            return replace(*args, **kwargs)

        with patch.object(checkout.os, "replace", fail_second), self.assertRaises((ValueError, OSError)):
            candidate.apply([edit(), edit("ababa", "fixed", OTHER)])
        self.assertEqual(candidate.sources(), {MAIN: ORIGINAL, OTHER: "ababa\n"})

    def test_source_head_drift_prevents_apply_and_commit(self):
        candidate = Checkout(self.root, self.run, [MAIN])
        candidate.apply([edit()])
        git(self.root, "commit", "--allow-empty", "-qm", "Advanced source")
        with self.assertRaises(ValueError):
            candidate.apply([edit("updated", "other")])
        with self.assertRaises(ValueError):
            candidate.commit("Stale change")
        self.assertEqual(git(candidate.path, "rev-parse", "HEAD"), self.head)

    def test_extra_or_changed_files_block_publication_even_if_ignored(self):
        candidate = Checkout(self.root, self.run, [MAIN])
        candidate.apply([edit()])
        for name in ("local.ignored", "tests/check.py", OTHER, MAIN, ".git/config"):
            path = candidate.path / name
            original = path.read_bytes() if path.exists() else None
            path.write_bytes(b"unexpected\n")
            with self.subTest(name=name), self.assertRaises(ValueError):
                candidate.commit("Unexpected change")
            if original is None:
                path.unlink()
            else:
                path.write_bytes(original)
        with self.assertRaises(ValueError):
            candidate.commit("With\nextra lines")

    def test_status_under_a_different_umask_does_not_interrupt_review(self):
        previous = os.umask(0o077)
        try:
            candidate = Checkout(self.root, self.run, [MAIN])
            os.umask(0o022)
            self.assertEqual(git(candidate.path, "status", "--short"), "")
            self.assertEqual((candidate.path / ".git/index").stat().st_mode & 0o777, 0o600)
            candidate.apply([edit()])
            self.assertEqual(git(candidate.path, "status", "--porcelain"), "M " + MAIN)
            self.assertIn("+updated", candidate.diff())
            candidate.commit("Update the phase")
            self.assertEqual(git(candidate.path, "status", "--short"), "")
            self.assertEqual((candidate.path / ".git/index").stat().st_mode & 0o777, 0o600)
        finally:
            os.umask(previous)

    def test_staged_changes_block_commit_even_when_worktree_matches(self):
        candidate = Checkout(self.root, self.run, [MAIN])
        candidate.apply([edit()])
        git(candidate.path, "add", MAIN)
        with self.assertRaises(ValueError):
            candidate.commit("Already staged")
        self.assertEqual(git(candidate.path, "rev-parse", "HEAD"), self.head)

    def test_replaced_parent_cannot_redirect_an_edit_into_the_original(self):
        candidate = Checkout(self.root, self.run, [OTHER])
        parent = candidate.path / "src/tasks"
        parent.rename(candidate.path / "old")
        parent.symlink_to(self.root / "src/tasks", target_is_directory=True)
        with self.assertRaises(ValueError):
            candidate.apply([edit("ababa", "broken", OTHER)])
        self.assertEqual((self.root / OTHER).read_text(), "ababa\n")

    def test_no_repository_hooks_filters_or_inherited_git_overrides(self):
        hook = self.root / "hooks"
        hook.mkdir()
        marker = self.root / "unsafe.ignored"
        script = hook / "pre-commit"
        script.write_text(f'#!/bin/sh\ntouch "{marker}"\n')
        script.chmod(0o755)
        (self.root / ".gitattributes").write_text("*.rt filter=unsafe ident text eol=crlf\n")
        git(self.root, "add", ".gitattributes")
        git(self.root, "commit", "-qm", "Add attributes")
        git(self.root, "config", "core.hooksPath", str(hook))
        git(self.root, "config", "filter.unsafe.clean", str(script))
        git(self.root, "config", "filter.unsafe.smudge", str(script))
        with patch.dict(os.environ, GIT_DIR=str(self.root / ".git"), GIT_WORK_TREE=str(self.root),
                        GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.hooksPath", GIT_CONFIG_VALUE_0=str(hook)):
            candidate = Checkout(self.root, self.run, [MAIN])
            self.assertEqual(candidate.sources()[MAIN], ORIGINAL)
            candidate.apply([edit()])
            self.assertIn("+updated", candidate.diff())
            candidate.commit("Plain bytes")
        self.assertFalse(marker.exists())
        self.assertEqual(git(self.root, "show", "HEAD:" + MAIN), ORIGINAL.strip())


if __name__ == "__main__":
    unittest.main()

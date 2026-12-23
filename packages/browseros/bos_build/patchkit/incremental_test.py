"""Exercise real Git patches, history adoption, rollback and cache preservation."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from bos_build.core.checkout_lock import lock_path_for
from bos_build.patchkit.batch_apply import apply_all_patches, apply_single_patch
from bos_build.patchkit.incremental import PatchSession, Snapshot


def git(repo, *args, data=None):
    return subprocess.run(
        ["git", *args],
        cwd=repo,
        input=data,
        capture_output=True,
        check=True,
        env={
            **os.environ,
            "GIT_AUTHOR_NAME": "test",
            "GIT_AUTHOR_EMAIL": "t@t",
            "GIT_COMMITTER_NAME": "test",
            "GIT_COMMITTER_EMAIL": "t@t",
        },
    ).stdout


def init(repo):
    repo.mkdir(parents=True)
    git(repo, "init", "-q")
    git(repo, "config", "core.autocrlf", "false")


class IncrementalPatchTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.checkout = self.root / "chromium" / "src"
        init(self.checkout)
        (self.checkout / "chrome").mkdir()
        (self.checkout / "chrome/a.txt").write_bytes(b"base a\n")
        (self.checkout / "chrome/b.txt").write_bytes(b"base b\n")
        git(self.checkout, "add", ".")
        git(self.checkout, "commit", "-qm", "Chromium base")
        self.base = git(self.checkout, "rev-parse", "HEAD").decode().strip()
        self.source = self.root / "product"
        init(self.source)
        self.package = self.source / "package"
        self.patches = self.package / "chromium_patches"
        self.patches.mkdir(parents=True)
        (self.package / "BASE_COMMIT").write_text(self.base)
        self.context = SimpleNamespace(
            chromium_src=self.checkout,
            get_patches_dir=lambda: self.patches,
        )
        self.state = (
            self.checkout.parent
            / ".browseros-patch-state"
            / lock_path_for(self.checkout).stem
        )

    def patch(self, key="chrome/a.txt", before=b"base a\n", after=b"old a\n"):
        """Build the patch elsewhere, without disturbing the target checkout."""
        with tempfile.TemporaryDirectory() as temp:
            sandbox = Path(temp) / "repo"
            init(sandbox)
            target = sandbox / key
            target.parent.mkdir(parents=True, exist_ok=True)
            if before is not None:
                target.write_bytes(before)
            git(sandbox, "add", ".")
            git(sandbox, "commit", "--allow-empty", "-qm", "base")
            if after is None:
                target.unlink()
            else:
                target.write_bytes(after)
                if before is None:
                    git(sandbox, "add", "-N", "--", key)
            content = git(sandbox, "diff", "--full-index", "--", key)
        patch = self.patches / key
        patch.parent.mkdir(parents=True, exist_ok=True)
        patch.write_bytes(content)
        return patch

    def apply(self, **kwargs):
        return apply_all_patches(self.context, **kwargs)

    def commit_source(self):
        git(self.source, "add", ".")
        git(self.source, "commit", "-qm", "patch revision")

    def contents(self, key="chrome/a.txt"):
        return (self.checkout / key).read_bytes()

    def manifest(self):
        return (self.state / "manifest.json").read_bytes()

    def test_update_preserves_cache_index_and_unchanged_timestamps(self):
        self.patch()
        self.patch("chrome/b.txt", b"base b\n", b"old b\n")
        self.assertEqual(self.apply(), (2, []))
        unaffected = self.checkout / "chrome/b.txt"
        os.utime(unaffected, ns=(1_600_000_000_000_000_000,) * 2)
        mtime = unaffected.stat().st_mtime_ns
        cache = self.checkout / "out/Default/obj/cached.obj"
        cache.parent.mkdir(parents=True)
        cache.write_bytes(b"compiled output")
        cache_time = cache.stat().st_mtime_ns
        index = (self.checkout / ".git/index").read_bytes()
        self.patch(after=b"new a\n")
        self.assertEqual(self.apply(), (2, []))
        self.assertEqual(self.contents(), b"new a\n")
        self.assertEqual(unaffected.stat().st_mtime_ns, mtime)
        self.assertEqual(cache.read_bytes(), b"compiled output")
        self.assertEqual(cache.stat().st_mtime_ns, cache_time)
        self.assertEqual((self.checkout / ".git/index").read_bytes(), index)
        document = json.loads(self.manifest())
        self.assertIn("patch_sha256", document["patches"]["chrome/a.txt"])

    def test_update_added_file_and_then_remove_its_patch(self):
        patch = self.patch("chrome/new.txt", None, b"old\n")
        self.assertEqual(self.apply(), (1, []))
        self.patch("chrome/new.txt", None, b"new\n")
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents("chrome/new.txt"), b"new\n")
        patch.unlink()
        self.assertEqual(self.apply(), (0, []))
        self.assertFalse((self.checkout / "chrome/new.txt").exists())

    def test_delete_file_and_restore_when_patch_removed(self):
        patch = self.patch(after=None)
        self.assertEqual(self.apply(), (1, []))
        self.assertFalse((self.checkout / "chrome/a.txt").exists())
        patch.unlink()
        self.assertEqual(self.apply(), (0, []))
        self.assertEqual(self.contents(), b"base a\n")

    def test_update_from_modification_to_deletion(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        self.patch(after=None)
        self.assertEqual(self.apply(), (1, []))
        self.assertFalse((self.checkout / "chrome/a.txt").exists())

    def test_additional_edit_blocks_entire_batch_even_outside_patch_hunk(self):
        self.patch()
        self.patch("chrome/b.txt", b"base b\n", b"old b\n")
        self.assertEqual(self.apply(), (2, []))
        manifest = self.manifest()
        (self.checkout / "chrome/b.txt").write_bytes(b"old b\nmanual addition\n")
        self.patch(after=b"new a\n")
        self.patch("chrome/b.txt", b"base b\n", b"new b\n")
        count, failed = self.apply()
        self.assertEqual((count, failed), (0, ["chrome/b.txt"]))
        self.assertEqual(self.contents(), b"old a\n")
        self.assertEqual(self.contents("chrome/b.txt"), b"old b\nmanual addition\n")
        self.assertEqual(self.manifest(), manifest)

    def test_removed_patch_with_local_edits_is_preserved(self):
        patch = self.patch()
        self.assertEqual(self.apply(), (1, []))
        (self.checkout / "chrome/a.txt").write_bytes(b"manual\n")
        patch.unlink()
        self.assertEqual(self.apply(), (0, ["chrome/a.txt"]))
        self.assertEqual(self.contents(), b"manual\n")

    def test_first_run_adopts_exact_historical_patch(self):
        old = self.patch()
        old_data = old.read_bytes()
        self.commit_source()
        git(self.checkout, "apply", "-", data=old_data)
        self.patch(after=b"latest\n")
        self.commit_source()
        self.assertFalse(self.state.exists())
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"latest\n")
        self.assertTrue((self.state / "manifest.json").exists())

    def test_first_run_history_adopts_added_file(self):
        old = self.patch("chrome/new.txt", None, b"old\n")
        self.commit_source()
        git(self.checkout, "apply", "-", data=old.read_bytes())
        self.patch("chrome/new.txt", None, b"latest\n")
        self.commit_source()
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents("chrome/new.txt"), b"latest\n")

    def test_history_adoption_preserves_staged_changes_and_index(self):
        old = self.patch()
        self.commit_source()
        git(self.checkout, "apply", "-", data=old.read_bytes())
        git(self.checkout, "add", "chrome/a.txt")
        index = (self.checkout / ".git/index").read_bytes()
        self.patch(after=b"latest\n")
        self.commit_source()
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"latest\n")
        self.assertEqual((self.checkout / ".git/index").read_bytes(), index)

    def test_history_does_not_adopt_user_edits_or_require_index_match(self):
        old = self.patch()
        self.commit_source()
        git(self.checkout, "apply", "-", data=old.read_bytes())
        git(self.checkout, "add", "chrome/a.txt")
        (self.checkout / "chrome/a.txt").write_bytes(b"old a\nextra\n")
        index = (self.checkout / ".git/index").read_bytes()
        self.patch(after=b"latest\n")
        self.commit_source()
        self.assertEqual(self.apply(), (0, ["chrome/a.txt"]))
        self.assertEqual(self.contents(), b"old a\nextra\n")
        self.assertEqual((self.checkout / ".git/index").read_bytes(), index)
        self.assertFalse(self.state.exists())

    def test_first_run_accepts_crlf_but_not_other_whitespace(self):
        self.patch()
        (self.checkout / "chrome/a.txt").write_bytes(b"old a\r\n")
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"old a\r\n")
        self.patch(after=b"latest\n")
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"latest\n")

    def test_missing_history_refuses_unknown_old_version(self):
        self.patch(after=b"new a\n")
        (self.checkout / "chrome/a.txt").write_bytes(b"unknown old\n")
        self.assertEqual(self.apply(), (0, ["chrome/a.txt"]))
        self.assertEqual(self.contents(), b"unknown old\n")

    def test_same_patch_does_not_adopt_extra_edits_as_trusted_state(self):
        patch = self.patch()
        git(self.checkout, "apply", "-", data=patch.read_bytes())
        (self.checkout / "chrome/a.txt").write_bytes(b"old a\nextra\n")
        self.assertEqual(self.apply(), (0, ["chrome/a.txt"]))
        self.assertFalse(self.state.exists())

    def test_new_baseline_cannot_silently_keep_old_file_contents(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        git(self.checkout, "checkout", "--", "chrome/a.txt")
        (self.checkout / "chrome/a.txt").write_bytes(b"new upstream\n")
        git(self.checkout, "add", "chrome/a.txt")
        git(self.checkout, "commit", "-qm", "new upstream baseline")
        (self.package / "BASE_COMMIT").write_bytes(
            git(self.checkout, "rev-parse", "HEAD").strip()
        )
        self.patch(before=b"new upstream\n", after=b"new upstream patched\n")
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"new upstream patched\n")

    def test_bad_patch_does_not_modify_any_files_or_index(self):
        self.patch()
        bad = self.patch("chrome/b.txt", b"base b\n", b"changed\n")
        bad.write_bytes(bad.read_bytes().replace(b"-base b", b"-wrong base"))
        index = (self.checkout / ".git/index").read_bytes()
        self.assertEqual(self.apply(), (0, ["chrome/b.txt"]))
        self.assertEqual(self.contents(), b"base a\n")
        self.assertEqual((self.checkout / ".git/index").read_bytes(), index)

    def test_dry_run_of_upgrade_does_not_change_files_or_state(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        manifest = self.manifest()
        self.patch(after=b"latest\n")
        self.assertEqual(self.apply(dry_run=True), (1, []))
        self.assertEqual(self.contents(), b"old a\n")
        self.assertEqual(self.manifest(), manifest)

    def test_write_failure_rolls_back_entire_batch_and_manifest(self):
        self.patch()
        self.patch("chrome/b.txt", b"base b\n", b"old b\n")
        self.assertEqual(self.apply(), (2, []))
        manifest = self.manifest()
        target = self.checkout / "chrome/a.txt"
        os.utime(target, ns=(1_600_000_000_000_000_000,) * 2)
        mtime = target.stat().st_mtime_ns
        self.patch(after=b"new a\n")
        self.patch("chrome/b.txt", b"base b\n", b"new b\n")
        write = PatchSession.write

        def fail_second(session, key, snapshot):
            if key == "chrome/b.txt" and snapshot.data == b"new b\n":
                raise OSError("simulated write failure")
            write(session, key, snapshot)

        with mock.patch.object(PatchSession, "write", fail_second):
            self.assertEqual(self.apply()[0], 0)
        self.assertEqual(self.contents(), b"old a\n")
        self.assertEqual(self.contents("chrome/b.txt"), b"old b\n")
        self.assertEqual(target.stat().st_mtime_ns, mtime)
        self.assertEqual(self.manifest(), manifest)
        self.assertFalse((self.state / "pending.json").exists())

    def test_interrupted_update_recovers_on_next_run(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        self.patch(after=b"latest\n")
        save = PatchSession._save_json

        def interrupt_manifest(session, path, document):
            if path == session.manifest:
                raise OSError("simulated interruption")
            save(session, path, document)

        # Simulate process loss by preventing the normal exception rollback.
        with (
            mock.patch.object(PatchSession, "_save_json", interrupt_manifest),
            mock.patch.object(
                PatchSession, "_restore", side_effect=OSError("process lost")
            ),
        ):
            self.assertEqual(self.apply()[0], 0)
        self.assertEqual(self.contents(), b"latest\n")
        self.assertTrue((self.state / "pending.json").exists())
        self.assertEqual(self.apply(dry_run=True)[0], 0)
        self.assertEqual(self.apply(), (1, []))
        self.assertFalse((self.state / "pending.json").exists())

    def test_interrupted_update_preserves_edits_made_after_interruption(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        self.patch(after=b"latest\n")
        save = PatchSession._save_json

        def interrupt_manifest(session, path, document):
            if path == session.manifest:
                raise OSError("simulated interruption")
            save(session, path, document)

        with (
            mock.patch.object(PatchSession, "_save_json", interrupt_manifest),
            mock.patch.object(
                PatchSession, "_restore", side_effect=OSError("process lost")
            ),
        ):
            self.assertEqual(self.apply()[0], 0)
        (self.checkout / "chrome/a.txt").write_bytes(b"latest\nmanual work\n")
        self.assertEqual(self.apply()[0], 0)
        self.assertEqual(self.contents(), b"latest\nmanual work\n")
        self.assertTrue((self.state / "pending.json").exists())

    def test_manifest_write_failure_restores_files_and_old_state(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        manifest = self.manifest()
        self.patch(after=b"latest\n")
        save = PatchSession._save_json
        interrupted = False

        def fail_once(session, path, document):
            nonlocal interrupted
            if path == session.manifest and not interrupted:
                interrupted = True
                raise OSError("manifest write failed")
            save(session, path, document)

        with mock.patch.object(PatchSession, "_save_json", fail_once):
            self.assertEqual(self.apply()[0], 0)
        self.assertEqual(self.contents(), b"old a\n")
        self.assertEqual(self.manifest(), manifest)
        self.assertFalse((self.state / "pending.json").exists())

    def test_binary_crlf_changes_are_not_treated_as_text_conversion(self):
        self.assertFalse(
            PatchSession.equivalent(Snapshot(b"a\0\r\n"), Snapshot(b"a\0\n"))
        )

    def test_single_patch_api_does_not_remove_other_records(self):
        self.patch()
        self.patch("chrome/b.txt", b"base b\n", b"old b\n")
        self.assertEqual(self.apply(), (2, []))
        path = self.patch(after=b"latest\n")
        self.assertEqual(
            apply_single_patch(path, self.checkout, relative_to=self.patches),
            (True, None),
        )
        self.assertEqual(self.contents("chrome/b.txt"), b"old b\n")
        self.assertEqual(len(json.loads(self.manifest())["patches"]), 2)

    def test_single_patch_infers_standard_patch_root(self):
        patch = self.patch()
        self.assertEqual(apply_single_patch(patch, self.checkout), (True, None))
        self.assertEqual(self.contents(), b"old a\n")

    def prepare_series(self):
        prerequisite = self.patch(after=b"series a\n").read_bytes()
        series = self.package / "series_patches"
        series.mkdir()
        (series / "series").write_text("prerequisite.patch\n")
        (series / "prerequisite.patch").write_bytes(prerequisite)
        self.patch(before=b"series a\n", after=b"series a\nold product\n")
        return prerequisite

    def test_series_changes_survive_product_upgrade_and_removal(self):
        self.prepare_series()
        (self.checkout / "chrome/a.txt").write_bytes(b"series a\n")
        self.assertEqual(self.apply(), (1, []))
        path = self.patch(before=b"series a\n", after=b"series a\nnew product\n")
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"series a\nnew product\n")
        path.unlink()
        self.assertEqual(self.apply(), (0, []))
        self.assertEqual(self.contents(), b"series a\n")

    def test_history_adoption_reconstructs_series_baseline(self):
        prerequisite = self.prepare_series()
        self.commit_source()
        git(self.checkout, "apply", "-", data=prerequisite)
        git(
            self.checkout,
            "apply",
            "-",
            data=(self.patches / "chrome/a.txt").read_bytes(),
        )
        self.patch(before=b"series a\n", after=b"series a\nnew product\n")
        self.commit_source()
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"series a\nnew product\n")

    def test_changed_series_prerequisites_stop_instead_of_losing_changes(self):
        self.prepare_series()
        (self.checkout / "chrome/a.txt").write_bytes(b"series a\n")
        self.assertEqual(self.apply(), (1, []))
        series_patch = self.package / "series_patches/prerequisite.patch"
        series_patch.write_bytes(
            series_patch.read_bytes().replace(b"+series a", b"+changed series")
        )
        before = self.manifest()
        self.assertEqual(self.apply(), (0, ["chrome/a.txt"]))
        self.assertEqual(self.contents(), b"series a\nold product\n")
        self.assertEqual(self.manifest(), before)

    def test_series_three_way_reconstruction_uses_only_sandbox_index(self):
        target = self.checkout / "chrome/a.txt"
        old = b"one\ntwo\nthree\nfour\n"
        target.write_bytes(old)
        git(self.checkout, "add", ".")
        git(self.checkout, "commit", "-qm", "old series baseline")
        prerequisite = self.patch(
            before=old, after=b"one\ntwo\nseries three\nfour\n"
        ).read_bytes()
        current = b"one\nupstream insertion\ntwo\nthree\nfour\n"
        target.write_bytes(current)
        git(self.checkout, "add", ".")
        git(self.checkout, "commit", "-qm", "current Chromium baseline")
        (self.package / "BASE_COMMIT").write_bytes(
            git(self.checkout, "rev-parse", "HEAD").strip()
        )
        series = self.package / "series_patches"
        series.mkdir()
        (series / "series").write_text("old-context.patch\n")
        (series / "old-context.patch").write_bytes(prerequisite)
        expected = b"one\nupstream insertion\ntwo\nseries three\nfour\n"
        self.patch(before=expected, after=expected + b"product\n")
        target.write_bytes(expected)
        index = (self.checkout / ".git/index").read_bytes()
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), expected + b"product\n")
        self.assertEqual((self.checkout / ".git/index").read_bytes(), index)

    def test_clean_checkout_can_reapply_recorded_patch(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        git(self.checkout, "checkout", "--", "chrome/a.txt")
        self.assertEqual(self.apply(), (1, []))
        self.assertEqual(self.contents(), b"old a\n")

    def test_rejects_patch_targets_outside_sources(self):
        for key in [
            "../outside",
            "out/Default/cache.obj",
            "OUT/Default/cache.obj",
            ".git/config",
            ".GIT/config",
            "chrome/../../outside",
        ]:
            session = PatchSession(self.checkout, self.patches)
            try:
                with self.assertRaises(RuntimeError):
                    session.target(key)
            finally:
                session.close()

    def test_corrupt_state_stops_without_overwriting_sources(self):
        self.patch()
        self.assertEqual(self.apply(), (1, []))
        doc = json.loads(self.manifest())
        digest = doc["patches"]["chrome/a.txt"]["after"]["sha256"]
        (self.state / "objects" / digest).write_bytes(b"corrupt")
        self.patch(after=b"new\n")
        self.assertEqual(self.apply()[0], 0)
        self.assertEqual(self.contents(), b"old a\n")


if __name__ == "__main__":
    unittest.main()

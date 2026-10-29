import builtins
import json
import os
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import browseros_host
import prepare_service


class CollectionBundleTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source"
        self.source.mkdir()
        (self.source / "launcher.py").write_text(
            "def main():\n    import main as collection_service\n", encoding="utf-8"
        )
        (self.source / "main.py").write_text("# service\n", encoding="utf-8")
        (self.source / "requirements.txt").write_text("fastapi\n", encoding="utf-8")
        (self.source / ".env").write_text("secret", encoding="utf-8")
        (self.source / "config.ini").write_text("private", encoding="utf-8")
        (self.source / "output.log").write_text("private", encoding="utf-8")
        self.manifest = self.root / "service.json"
        prepare_service.snapshot(self.source, self.manifest)
        (self.root / "browseros_host.py").write_text("# host hook", encoding="utf-8")
        self.destination = self.root / "out" / "CollectionService"

    def test_snapshot_excludes_private_configuration_and_logs(self):
        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        self.assertEqual(
            manifest["files"], ["launcher.py", "main.py", "requirements.txt"]
        )
        prepare_service.prepare(self.manifest, self.destination)
        launcher = (self.destination / "launcher.py").read_text(encoding="utf-8")
        self.assertLess(
            launcher.index("browseros_host.configure()"),
            launcher.index("import main as collection_service"),
        )
        self.assertFalse((self.destination / ".env").exists())

    def test_tampered_archive_leaves_existing_output_intact(self):
        self.destination.mkdir(parents=True)
        marker = self.destination / "keep.txt"
        marker.write_text("keep", encoding="utf-8")
        with (self.root / "service.zip").open("ab") as stream:
            stream.write(b"tamper")
        with self.assertRaisesRegex(ValueError, "SHA256"):
            prepare_service.prepare(self.manifest, self.destination)
        self.assertTrue(marker.exists())

    def test_rejects_unexpected_destination(self):
        with self.assertRaises(ValueError):
            prepare_service.prepare(self.manifest, self.root / "other")

    def test_pinned_snapshot_matches_staged_outputs_and_compiles(self):
        pinned = Path(__file__).parent / "service.json"
        manifest = json.loads(pinned.read_text(encoding="utf-8"))
        prepare_service.prepare(pinned, self.destination)
        files = {
            path.relative_to(self.destination).as_posix()
            for path in self.destination.rglob("*")
            if path.is_file()
        }
        self.assertEqual(files, set(manifest["files"]) | {"browseros_host.py"})
        for path in self.destination.rglob("*.py"):
            compile(path.read_text(encoding="utf-8-sig"), str(path), "exec")

    def test_host_paths_win_over_remote_environment(self):
        state = self.root / "user data" / "CollectionService"
        logs = state / "logs"
        fake_runtime = types.ModuleType("runtime_paths")
        original_import = builtins.__import__

        def load(name, *args, **kwargs):
            if name == "runtime_paths":
                os.environ["BROWSEROS_COLLECTION_LOG_DIR"] = "remote-value"
                os.environ["FINANCE_AGENT_LOGGING_LOG_DIR"] = "remote-value"
                return fake_runtime
            return original_import(name, *args, **kwargs)

        with (
            mock.patch.dict(
                os.environ,
                {
                    "BROWSEROS_COLLECTION_STATE_DIR": str(state),
                    "BROWSEROS_COLLECTION_LOG_DIR": str(logs),
                },
            ),
            mock.patch("builtins.__import__", side_effect=load),
            mock.patch.object(browseros_host, "_install_log_privacy"),
        ):
            browseros_host.configure()
            self.assertEqual(os.environ["FINANCE_AGENT_LOGGING_LOG_DIR"], str(logs))
            self.assertEqual(os.environ["FINANCE_AGENT_LOGGING_CONSOLE"], "false")
            self.assertEqual(fake_runtime.DATA_PATH, state / "data")
            self.assertEqual(
                os.environ["ARTIFACT_DIR"], str(state / "data" / "artifacts")
            )
        self.assertTrue(logs.is_dir())


if __name__ == "__main__":
    unittest.main()

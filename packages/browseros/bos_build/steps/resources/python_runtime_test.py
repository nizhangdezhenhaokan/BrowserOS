"""Verify the actual vendored Python, GN outputs, and installer staging."""

import contextlib
import importlib.util
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from ...lib.paths import get_package_root
from .resources import copy_resources_impl

ROOT = get_package_root()
RESOURCE = ROOT / "resources/python_runtime"
SPEC = importlib.util.spec_from_file_location(
    "prepare_runtime", RESOURCE / "prepare_runtime.py"
)
RUNTIME = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RUNTIME)
ARCHIVE = RESOURCE / RUNTIME.ARCHIVE_NAME
PACKAGES = json.loads((RESOURCE / "site-packages.json").read_text(encoding="utf-8"))


def patched_source(relative):
    lines = (
        (ROOT / "chromium_patches" / relative).read_text(encoding="utf-8").splitlines()
    )
    return "\n".join(
        line[1:]
        for line in lines
        if line.startswith(("+", " ")) and not line.startswith("+++")
    )


class PythonRuntimeTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.destination = self.root / "python_runtime"

    def test_staged_files_match_every_declared_gn_output(self):
        RUNTIME.prepare_runtime(ARCHIVE, self.destination)
        build = patched_source("chrome/installer/python_runtime/BUILD.gn")
        outputs = set(re.findall(r'"\$root_out_dir/python_runtime/([^"\n]+)"', build))
        outputs.discard("Lib/site-packages/${file}")
        outputs.update(f"Lib/site-packages/{name}" for name in PACKAGES["files"])
        actual = {
            path.relative_to(self.destination).as_posix()
            for path in self.destination.rglob("*")
            if path.is_file()
        }
        self.assertEqual(actual, outputs)
        self.assertEqual(
            (self.destination / "python312._pth").read_text(encoding="utf-8"),
            RUNTIME.PTH_CONTENT,
        )
        # Downgrading must remove the former interpreter and its extensions.
        stale_files = ("python314.dll", "python314.zip", "python314._pth", "_zstd.pyd")
        for name in stale_files:
            (self.destination / name).write_bytes(b"old")
        RUNTIME.prepare_runtime(ARCHIVE, self.destination)
        for name in stale_files:
            self.assertFalse((self.destination / name).exists(), name)

    def test_bad_archive_leaves_previous_runtime_intact(self):
        self.destination.mkdir()
        marker = self.destination / "previous.txt"
        marker.write_text("previous")
        bad_archive = self.root / "bad.zip"
        bad_archive.write_bytes(b"invalid archive")
        with self.assertRaisesRegex(ValueError, "SHA256 mismatch"):
            RUNTIME.prepare_runtime(bad_archive, self.destination)
        self.assertEqual(marker.read_text(), "previous")

    def test_bad_packages_archive_leaves_previous_runtime_intact(self):
        self.destination.mkdir()
        marker = self.destination / "previous.txt"
        marker.write_text("previous")
        manifest = self.root / "site-packages.json"
        manifest.write_text(json.dumps(PACKAGES), encoding="utf-8")
        (self.root / PACKAGES["archive"]).write_bytes(b"incomplete dependency bundle")
        with self.assertRaisesRegex(
            ValueError, "site-packages archive SHA256 mismatch"
        ):
            RUNTIME.prepare_runtime(ARCHIVE, self.destination, manifest)
        self.assertEqual(marker.read_text(), "previous")

    def test_collection_service_dependencies_are_in_the_bundle(self):
        with zipfile.ZipFile(
            ROOT / "resources/collection_service/service.zip"
        ) as bundle:
            requirements = bundle.read("requirements.txt").decode("utf-8-sig")
        distributions = {
            re.sub(r"[-_.]+", "-", item["name"]).lower()
            for item in PACKAGES["distributions"]
        }
        missing = []
        for line in requirements.splitlines():
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            # This bundle targets Windows; uvloop is explicitly Unix-only.
            if 'sys_platform != "win32"' in line:
                continue
            name = re.split(r"[=<>!~;\s]", line.strip(), maxsplit=1)[0]
            if re.sub(r"[-_.]+", "-", name).lower() not in distributions:
                missing.append(name)
        self.assertEqual(missing, [], f"Missing collection dependencies: {missing}")

    def test_copy_config_stages_archive_and_builder(self):
        import yaml

        config = yaml.safe_load(
            (ROOT / "bos_build/config/copy_resources.yaml").read_text()
        )
        operation = next(
            op for op in config["copy_operations"] if "Python Embeddable" in op["name"]
        )
        copy_config = self.root / "copy.yaml"
        copy_config.write_text(yaml.safe_dump({"copy_operations": [operation]}))
        context = SimpleNamespace(
            root_dir=ROOT,
            chromium_src=self.root / "chromium",
            product=SimpleNamespace(id="browseros"),
            build_type="release",
            architecture="x64",
            get_copy_resources_config=lambda: copy_config,
        )
        with patch(
            "bos_build.steps.resources.resources.get_platform", return_value="windows"
        ):
            self.assertTrue(copy_resources_impl(context))
        staged = context.chromium_src / operation["destination"]
        self.assertEqual(
            (staged / RUNTIME.ARCHIVE_NAME).read_bytes(), ARCHIVE.read_bytes()
        )
        self.assertTrue((staged / "prepare_runtime.py").is_file())
        self.assertTrue((staged / "site-packages.zip").is_file())
        self.assertEqual(
            json.loads((staged / "site-packages.json").read_text(encoding="utf-8")),
            PACKAGES,
        )

    @unittest.skipUnless(sys.platform == "win32", "Windows embeddable interpreter")
    def test_relocated_interpreter_runs_script_without_host_python(self):
        RUNTIME.prepare_runtime(ARCHIVE, self.destination)
        relocated = self.root / "GensideAI portable 测试" / "python_runtime"
        relocated.parent.mkdir()
        shutil.move(self.destination, relocated)
        (relocated / "Lib/site-packages/bundled_probe.py").write_text("answer = 42\n")
        script = self.root / "script.py"
        script.write_text(
            "import sys, json, ssl, sqlite3, ctypes, zlib, decimal, asyncio\n"
            "import bundled_probe\n"
            "assert bundled_probe.answer == 42\n"
            "assert sqlite3.connect(':memory:').execute('select 42').fetchone()[0] == 42\n"
            "assert zlib.decompress(zlib.compress(b'gensideai')) == b'gensideai'\n"
            "print(json.dumps({'version': sys.version.split()[0], 'executable': sys.executable, "
            "'path': sys.path, 'isolated': sys.flags.isolated, 'answer': bundled_probe.answer}))\n"
        )
        env = os.environ.copy()
        env.update(
            PATH="",
            PYTHONHOME=str(self.root / "missing-python"),
            PYTHONPATH=str(self.root / "host-packages"),
            PYTHONUSERBASE=str(self.root / "host-user"),
        )
        result = subprocess.run(
            [str(relocated / "python.exe"), str(script)],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        report = json.loads(result.stdout)
        self.assertEqual(report["version"], "3.12.6")
        self.assertEqual(report["isolated"], 1)
        self.assertEqual(report["answer"], 42)
        for entry in report["path"]:
            self.assertTrue(Path(entry).is_relative_to(relocated), entry)

    @unittest.skipUnless(sys.platform == "win32", "Windows native dependency packages")
    def test_bundled_packages_and_playwright_driver_are_portable(self):
        relocated = self.root / "GensideAI 第三方包 portable" / "python_runtime"
        RUNTIME.prepare_runtime(ARCHIVE, relocated)
        env = os.environ.copy()
        env.pop("PLAYWRIGHT_NODEJS_PATH", None)
        env.pop("NODE_OPTIONS", None)
        env.update(
            PATH="",
            PYTHONHOME=str(self.root / "missing-python"),
            PYTHONPATH=str(self.root / "missing-host-packages"),
            PYTHONUSERBASE=str(self.root / "missing-host-user"),
            PYTHONDONTWRITEBYTECODE="1",
        )
        result = subprocess.run(
            [str(relocated / "python.exe"), str(RESOURCE / "smoke_test.py")],
            cwd=self.root,
            env=env,
            capture_output=True,
            text=True,
            check=True,
            timeout=120,
        )
        report = json.loads(result.stdout)
        self.assertEqual(report["python"], "3.12.6")
        self.assertEqual(report["smoke"], "passed")
        self.assertTrue(
            {
                "python-dotenv",
                "PyYAML",
                "httptools",
                "watchfiles",
                "websockets",
            }.issubset(report["packages"])
        )

    @unittest.skipUnless(sys.platform == "win32", "Windows collection service launcher")
    def test_bundled_interpreter_starts_the_actual_collection_service(self):
        with socket.socket() as probe:
            try:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                probe.bind(("127.0.0.1", 27084))
            except OSError:
                self.skipTest("The fixed collection service port is occupied")
        collection = ROOT / "resources/collection_service"
        spec = importlib.util.spec_from_file_location(
            "prepare_collection_service", collection / "prepare_service.py"
        )
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        service = self.root / "真实服务 portable" / "CollectionService"
        builder.prepare(collection / "service.json", service)
        runtime = service.parent / "python_runtime"
        RUNTIME.prepare_runtime(ARCHIVE, runtime)
        state = self.root / "writable user data"
        result = subprocess.run(
            [
                sys.executable,
                "-I",
                str(collection / "smoke_test.py"),
                "--python",
                str(runtime / "python.exe"),
                "--service",
                str(service),
                "--browser",
                str(runtime / "python.exe"),
                "--state-dir",
                str(state),
                "--offline",
                "--timeout",
                "30",
            ],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["smoke"], "passed")
        self.assertEqual(report["exit_code"], 0)
        self.assertEqual(report["configuration"], "offline")
        self.assertEqual(len(report["queues"]), 4)
        self.assertTrue(all(report["queues"].values()))
        self.assertTrue((state / "logs/collection.log").is_file())

    @unittest.skipUnless(sys.platform == "win32", "Windows archive staging")
    def test_chromium_archive_manifest_places_runtime_beside_executable(self):
        # Run Chromium's actual staging function against the patched manifest.
        chromium_src = Path(
            os.environ.get("CHROMIUM_SRC", ROOT.parents[2] / "chromium/src")
        )
        module_path = (
            chromium_src / "chrome/tools/build/win/create_installer_archive.py"
        )
        if not module_path.is_file():
            self.skipTest("Chromium checkout unavailable")
        spec = importlib.util.spec_from_file_location(
            "create_installer_archive", module_path
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.options = SimpleNamespace(use_static_angle="False")
        RUNTIME.prepare_runtime(ARCHIVE, self.destination)
        manifest = self.root / "chrome.release"
        manifest.write_text(
            "[GENERAL]\n"
            + "\n".join(
                line
                for line in patched_source(
                    "chrome/installer/mini_installer/chrome.release"
                ).splitlines()
                if line.startswith("python_runtime")
            )
        )
        config = module.Readconfig(str(manifest), "1.2.3.4")
        staging = self.root / "staging"
        staging.mkdir()
        # The archive builder receives a relative build_dir from GN. Its
        # case-insensitive globbing does not support an absolute Windows drive.
        with contextlib.chdir(self.root):
            module.CopySectionFilesToStagingDir(
                config, "GENERAL", str(staging), ".", False
            )
        installed = staging / "Chrome-bin/python_runtime"
        self.assertTrue((installed / "python.exe").is_file(), list(staging.rglob("*")))
        self.assertTrue((installed / "Lib/site-packages/README.txt").is_file())
        self.assertFalse((staging / "Chrome-bin/1.2.3.4/python_runtime").exists())
        actual = {
            p.relative_to(installed).as_posix()
            for p in installed.rglob("*")
            if p.is_file()
        }
        original = {
            p.relative_to(self.destination).as_posix()
            for p in self.destination.rglob("*")
            if p.is_file()
        }
        self.assertEqual(actual, original)
        archive_inputs = {Path(name).as_posix() for name in module.g_archive_inputs}
        self.assertTrue(
            {f"python_runtime/{name}" for name in original}.issubset(archive_inputs)
        )


if __name__ == "__main__":
    unittest.main()

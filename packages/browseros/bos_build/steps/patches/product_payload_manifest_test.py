#!/usr/bin/env python3
"""Tests for product payload manifest patches."""

import contextlib
import importlib.util
import os
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from ...lib.paths import get_package_root


PATCHES = get_package_root() / "chromium_patches"


def _patched_source(relative_path: str) -> str:
    """Reconstruct the changed source regions from a unified diff."""
    source_lines: list[str] = []
    in_hunk = False

    for line in (PATCHES / relative_path).read_text().splitlines():
        if line.startswith("@@"):
            in_hunk = True
            continue
        if not in_hunk:
            continue
        if line.startswith("diff --git "):
            in_hunk = False
            continue
        if line.startswith(("+", " ")):
            source_lines.append(line[1:])

    return "\n".join(source_lines)


def _source_literals(source: str) -> set[str]:
    return set(re.findall(r'"([^"\n]+\.(?:crx|json))"', source))


def _conditional_sources(source: str, condition: str) -> set[str]:
    match = re.search(
        rf"if \({re.escape(condition)}\) \{{\n(?P<body>.*?)\n\}}",
        source,
        re.DOTALL,
    )
    if match is None:
        raise AssertionError(f"missing GN condition: {condition}")
    return _source_literals(match.group("body"))


class ProductPayloadManifestPatchTest(unittest.TestCase):
    def test_new_file_hunks_are_complete(self) -> None:
        mismatches = []
        for path in PATCHES.rglob("*"):
            if not path.is_file():
                continue
            patch = path.read_text(encoding="utf-8")
            match = re.search(r"^@@ -0,0 \+1,(\d+) @@$", patch, re.MULTILINE)
            if match is None:
                continue
            added_lines = sum(
                1
                for line in patch.splitlines()
                if line.startswith("+") and not line.startswith("+++")
            )
            if int(match.group(1)) != added_lines:
                mismatches.append(
                    (path.relative_to(PATCHES).as_posix(), int(match.group(1)), added_lines)
                )
        self.assertEqual(mismatches, [])

    def test_windows_manifest_carries_both_server_layouts(self) -> None:
        manifest = _patched_source("chrome/installer/mini_installer/chrome.release")
        browseros_block = "\n".join(
            (
                "BrowserOSServer\\default\\resources\\*.*: %(VersionDir)s\\BrowserOSServer\\default\\resources\\",
                "BrowserOSServer\\default\\resources\\bin\\*.*: %(VersionDir)s\\BrowserOSServer\\default\\resources\\bin\\",
                "BrowserOSServer\\default\\resources\\bin\\third_party\\*.*: %(VersionDir)s\\BrowserOSServer\\default\\resources\\bin\\third_party\\",
                "BrowserOSServer\\default\\resources\\db\\migrations\\*.*: %(VersionDir)s\\BrowserOSServer\\default\\resources\\db\\migrations\\",
                "BrowserOSServer\\default\\resources\\db\\migrations\\meta\\*.*: %(VersionDir)s\\BrowserOSServer\\default\\resources\\db\\migrations\\meta\\",
            )
        )
        browserclaw_block = "\n".join(
            (
                "BrowserClawServer\\default\\resources\\*.*: %(VersionDir)s\\BrowserClawServer\\default\\resources\\",
                "BrowserClawServer\\default\\resources\\bin\\*.*: %(VersionDir)s\\BrowserClawServer\\default\\resources\\bin\\",
                "BrowserClawServer\\default\\resources\\db\\migrations\\*.*: %(VersionDir)s\\BrowserClawServer\\default\\resources\\db\\migrations\\",
                "BrowserClawServer\\default\\resources\\db\\migrations\\meta\\*.*: %(VersionDir)s\\BrowserClawServer\\default\\resources\\db\\migrations\\meta\\",
            )
        )

        self.assertIn(browseros_block, manifest)
        self.assertIn(browserclaw_block, manifest)
        self.assertNotIn(
            "BrowserClawServer\\default\\resources\\bin\\third_party", manifest
        )

    def test_windows_manifest_carries_bundled_extensions(self) -> None:
        manifest = _patched_source("chrome/installer/mini_installer/chrome.release")

        self.assertIn(
            "browseros_extensions\\*.*: %(VersionDir)s\\browseros_extensions\\",
            manifest.splitlines(),
        )

    @unittest.skipUnless(os.name == "nt", "Windows installer staging")
    def test_installer_preserves_nested_skill_recorder_runtime(self) -> None:
        chromium_src = Path(
            os.environ.get(
                "CHROMIUM_SRC", get_package_root().parents[2] / "chromium/src"
            )
        )
        script = chromium_src / "chrome/tools/build/win/create_installer_archive.py"
        if not script.is_file():
            self.skipTest("Chromium checkout unavailable")
        spec = importlib.util.spec_from_file_location("recorder_archive_test", script)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.options = SimpleNamespace(use_static_angle="False")
        manifest = _patched_source("chrome/installer/mini_installer/chrome.release")
        entries = [line for line in manifest.splitlines() if "skill-recorder:" in line]
        self.assertEqual(len(entries), 1)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            relative = Path("BrowserOSServer/default/resources/skill-recorder")
            files = [
                "package.json",
                "dist/assets/index.js",
                "dist-electron/assets/tessdata/eng.traineddata",
                "node_modules/electron/dist/electron.exe",
                "node_modules/node-pty/prebuilds/win32-x64/conpty.node",
            ]
            for name in files:
                file = root / relative / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(name)
            config_file = root / "chrome.release"
            config_file.write_text("[GENERAL]\n" + entries[0] + "\n")
            config = module.Readconfig(str(config_file), "1.2.3.4")
            staging = root / "staging"
            staging.mkdir()
            with contextlib.chdir(root):
                module.CopySectionFilesToStagingDir(
                    config, "GENERAL", str(staging), ".", False
                )
            installed = staging / "Chrome-bin/1.2.3.4" / relative
            self.assertEqual(
                {
                    p.relative_to(installed).as_posix()
                    for p in installed.rglob("*")
                    if p.is_file()
                },
                set(files),
            )
            for name in files:
                self.assertEqual((installed / name).read_text(), name)

    def test_gn_sources_follow_product_matrix(self) -> None:
        build = _patched_source("chrome/browser/browseros/bundled_extensions/BUILD.gn")
        assignment = re.search(
            r"_bundled_extensions_sources = \[(?P<body>.*?)\]",
            build,
            re.DOTALL,
        )
        self.assertIsNotNone(assignment)
        assert assignment is not None

        manifest = "bundled_extensions.json"
        agent = "jfpadlgdnohhlkcfimbeogeiajjcafkm.crx"
        bug_reporter = "adlpneommgkgeanpaekgoaolcpncohkf.crx"
        browserclaw = "pjimfkbpehlcllblajnpfamdfjhhlgkc.crx"
        base_sources = _source_literals(assignment.group("body"))
        browseros_sources = _conditional_sources(
            build,
            "browseros_allow_runtime_product_override || browseros_product_browseros",
        )
        browserclaw_sources = _conditional_sources(
            build,
            "browseros_allow_runtime_product_override || browseros_product_browserclaw",
        )

        self.assertIn('import("//chrome/browser/browseros/buildflags.gni")', build)
        self.assertEqual(base_sources, {manifest})
        self.assertEqual(browseros_sources, {agent})
        self.assertEqual(browserclaw_sources, {browserclaw, bug_reporter})
        self.assertEqual(
            base_sources | browseros_sources,
            {manifest, agent},
        )
        self.assertEqual(
            base_sources | browserclaw_sources,
            {manifest, browserclaw, bug_reporter},
        )
        self.assertEqual(
            base_sources | browseros_sources | browserclaw_sources,
            {manifest, agent, browserclaw, bug_reporter},
        )


if __name__ == "__main__":
    unittest.main()

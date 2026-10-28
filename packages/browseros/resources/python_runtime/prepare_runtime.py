#!/usr/bin/env python3
"""Stage the pinned Windows x64 embeddable Python without host dependencies."""

import argparse
import hashlib
import json
import shutil
import tempfile
import zipfile
from pathlib import Path

ARCHIVE_NAME = "python-3.12.6-embed-amd64.zip"
ARCHIVE_SHA256 = "a86a2e28870967745d255cc597d1e4d19ae79e65e927cdc324baa0256202231c"
PTH_CONTENT = "python312.zip\n.\nLib/site-packages\nimport site\n"


def prepare_runtime(
    archive: Path, destination: Path, packages_manifest: Path | None = None
) -> None:
    """Validate before replacing the build-owned python_runtime directory."""
    if hashlib.sha256(archive.read_bytes()).hexdigest() != ARCHIVE_SHA256:
        raise ValueError(f"Python embeddable archive SHA256 mismatch: {archive}")
    if destination.name != "python_runtime":
        raise ValueError("Destination must be a build-owned python_runtime directory")
    packages_manifest = packages_manifest or archive.parent / "site-packages.json"
    manifest = json.loads(packages_manifest.read_text(encoding="utf-8"))
    if (
        manifest["schema_version"],
        manifest["python_version"],
        manifest["platform"],
    ) != (1, "3.12.6", "win-amd64"):
        raise ValueError("Incompatible site-packages manifest")
    packages_archive = packages_manifest.parent / manifest["archive"]
    if hashlib.sha256(packages_archive.read_bytes()).hexdigest() != manifest["sha256"]:
        raise ValueError(f"site-packages archive SHA256 mismatch: {packages_archive}")
    with zipfile.ZipFile(packages_archive) as packages:
        if set(packages.namelist()) != set(manifest["files"]):
            raise ValueError("site-packages archive does not match its file manifest")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
        staged = Path(temporary) / "python_runtime"
        with zipfile.ZipFile(archive) as bundle:
            bundle.extractall(staged)
        (staged / "python312._pth").write_text(PTH_CONTENT, encoding="utf-8")
        site_packages = staged / "Lib" / "site-packages"
        site_packages.mkdir(parents=True)
        with zipfile.ZipFile(packages_archive) as packages:
            packages.extractall(site_packages)
        shutil.copyfile(
            Path(__file__).with_name("browseros_python.py"),
            staged / "browseros_python.py",
        )
        # An actual file keeps this directory in the installer archive.
        (site_packages / "README.txt").write_text(
            "GensideAI bundled Python site-packages directory.\n",
            encoding="utf-8",
        )
        if destination.exists():
            shutil.rmtree(destination)
        shutil.move(str(staged), destination)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--packages-manifest", type=Path)
    args = parser.parse_args()
    prepare_runtime(args.archive, args.destination, args.packages_manifest)


if __name__ == "__main__":
    main()

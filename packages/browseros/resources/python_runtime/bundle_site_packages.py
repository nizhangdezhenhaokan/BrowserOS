#!/usr/bin/env python3
"""Snapshot an already-installed Windows Python 3.12 dependency tree offline."""

import argparse
import hashlib
import json
import zipfile
from email.parser import Parser
from pathlib import Path


def bundle_site_packages(source: Path, output: Path) -> dict:
    if not source.is_dir():
        raise FileNotFoundError(source)
    files = []
    for path in sorted(source.rglob("*")):
        relative = path.relative_to(source)
        if "__pycache__" in relative.parts or path.suffix in (".pyc", ".pyo"):
            continue
        if relative == Path(".lock"):
            continue
        if path.is_symlink():
            raise ValueError(f"Cannot bundle a link to an external resource: {path}")
        if path.is_file():
            files.append((path, relative.as_posix()))
    if not files:
        raise ValueError(f"site-packages is empty: {source}")
    output.mkdir(parents=True, exist_ok=True)
    archive = output / "site-packages.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for path, relative in files:
            entry = zipfile.ZipInfo(relative, date_time=(1980, 1, 1, 0, 0, 0))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            bundle.writestr(entry, path.read_bytes(), compresslevel=9)
    distributions = []
    for metadata in sorted(source.glob("*.dist-info/METADATA")):
        message = Parser().parsestr(metadata.read_text(encoding="utf-8"))
        distributions.append({"name": message["Name"], "version": message["Version"]})
    manifest = {
        "schema_version": 1,
        "python_version": "3.12.6",
        "platform": "win-amd64",
        "archive": archive.name,
        "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        "files": [relative for _, relative in files],
        "distributions": distributions,
    }
    (output / "site-packages.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path(__file__).parent)
    args = parser.parse_args()
    manifest = bundle_site_packages(args.source, args.output)
    print(
        f"Bundled {len(manifest['files'])} files, {len(manifest['distributions'])} distributions"
    )
    print(f"SHA256: {manifest['sha256']}")


if __name__ == "__main__":
    main()

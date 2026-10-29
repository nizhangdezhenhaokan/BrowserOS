"""Validate and stage the collection service snapshot beside the browser."""

import argparse
import hashlib
import json
import shutil
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


def snapshot(source: Path, manifest_path: Path) -> None:
    """Pin source only; never package credentials, logs, bytecode or task data."""
    files = sorted(
        path
        for path in source.rglob("*")
        if path.is_file()
        and "__pycache__" not in path.parts
        and (path.suffix == ".py" or path.name == "requirements.txt")
    )
    archive = manifest_path.parent / "service.zip"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for path in files:
            entry = zipfile.ZipInfo(path.relative_to(source).as_posix())
            entry.compress_type = zipfile.ZIP_DEFLATED
            bundle.writestr(entry, path.read_bytes())
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "archive": archive.name,
                "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                "files": [path.relative_to(source).as_posix() for path in files],
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )


def prepare(manifest_path: Path, destination: Path) -> None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if destination.name != "CollectionService" or manifest["schema_version"] != 1:
        raise ValueError("Invalid collection service destination/schema")
    expected = destination.parent.resolve() / "CollectionService"
    if destination.resolve() != expected:
        raise ValueError(
            "Collection service output must stay within its named build directory"
        )
    archive = manifest_path.parent / manifest["archive"]
    if hashlib.sha256(archive.read_bytes()).hexdigest() != manifest["sha256"]:
        raise ValueError("Collection service archive SHA256 mismatch")
    with zipfile.ZipFile(archive) as bundle:
        names = bundle.namelist()
        if len(names) != len(set(names)) or set(names) != set(manifest["files"]):
            raise ValueError("Collection service file manifest mismatch")
        for name in names:
            path = PurePosixPath(name)
            if path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name:
                raise ValueError("Unsafe collection service archive path")
            if path.suffix != ".py" and name != "requirements.txt":
                raise ValueError("Unexpected collection service file")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=destination.parent) as temporary:
            staged = Path(temporary) / "CollectionService"
            bundle.extractall(staged)
            launcher = staged / "launcher.py"
            original = launcher.read_text(encoding="utf-8")
            marker = "    import main as collection_service"
            if original.count(marker) != 1:
                raise ValueError("Unsupported collection service launcher")
            launcher.write_text(
                original.replace(
                    marker,
                    "    import browseros_host\n    browseros_host.configure()\n"
                    + marker
                    + "\n    browseros_host.protect_credentials(collection_service.app)",
                ),
                encoding="utf-8",
            )
            shutil.copyfile(
                manifest_path.parent / "browseros_host.py", staged / "browseros_host.py"
            )
            if destination.exists():
                # Only this explicitly named build output is replaced.
                shutil.rmtree(destination)
            shutil.move(str(staged), destination)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    if args.source:
        snapshot(args.source, args.manifest)
    if args.destination:
        prepare(args.manifest, args.destination)
    if not args.source and not args.destination:
        parser.error("Provide --source or --destination")


if __name__ == "__main__":
    main()

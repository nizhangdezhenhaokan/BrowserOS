"""Verified patch upgrades without resetting Chromium or touching its index/out.

The build CLI holds ChromiumCheckoutLock for the entire invocation. All patch
rendering happens in an isolated Git repository; only verified file replacements
reach the checkout. A journal makes a failed/interrupted replacement recoverable.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath

from ..core.checkout_lock import lock_path_for


class PatchStateError(RuntimeError):
    """An unsafe/unknown checkout state; leave it for the user to inspect."""


def _git(cwd: Path, *args: str, data: bytes | None = None):
    return subprocess.run(
        ["git", *args], cwd=cwd, input=data, capture_output=True, timeout=60
    )


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _mode(mode: int) -> int:
    return 0o644 if os.name == "nt" else (0o755 if mode & 0o111 else 0o644)


def _atomic_write(path: Path, data: bytes, *, mode=None, times=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if mode is not None:
            os.chmod(temporary, mode)
        os.replace(temporary, path)
        if times:
            os.utime(path, ns=times)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


@dataclass(frozen=True)
class Snapshot:
    data: bytes | None
    mode: int = 0o644
    times: tuple[int, int] | None = field(default=None, compare=False)


@dataclass
class Record:
    patch: bytes
    base_commit: str
    before: Snapshot
    after: Snapshot
    prerequisites: str = ""


@dataclass
class Change:
    key: str
    before: Snapshot
    after: Snapshot
    record: Record | None
    action: str


class PatchSession:
    def __init__(self, checkout: Path, patches: Path, *, dry_run: bool = False):
        self.checkout = checkout.resolve()
        self.patches = patches.resolve()
        self.dry_run = dry_run
        self.directory = (
            self.checkout.parent
            / ".browseros-patch-state"
            / lock_path_for(self.checkout).stem
        )
        self.manifest = self.directory / "manifest.json"
        self.journal = self.directory / "pending.json"
        self.owner = str(self.patches)
        self.records: dict[str, Record] = {}
        self.prerequisites: dict[str, list[bytes]] = {}
        self._temp = tempfile.TemporaryDirectory(prefix="browseros-patches-")
        self.sandbox = Path(self._temp.name)
        result = _git(self.sandbox, "init", "--quiet")
        if result.returncode:
            self.close()
            raise PatchStateError(result.stderr.decode(errors="replace"))
        self.base_commit = ""

    def close(self):
        self._temp.cleanup()

    def target(self, key: str, *, root: Path | None = None) -> Path:
        parts = PurePosixPath(key).parts
        if (
            not parts
            or PurePosixPath(key).is_absolute()
            or any(p in (".", "..") or p.casefold() == ".git" for p in parts)
            or "\\" in key
            or ":" in key
            or parts[0].casefold() == "out"
            or parts[0].casefold().startswith(".browseros-")
            or PurePosixPath(key).as_posix() != key
            or (
                os.name == "nt"
                and (
                    PureWindowsPath(key).is_reserved()
                    or any(p.endswith((".", " ")) for p in parts)
                )
            )
        ):
            raise PatchStateError(f"Unsafe patch target: {key}")
        path = root or self.checkout
        for part in parts:
            path = path / part
            if path.is_symlink() or path.is_junction():
                raise PatchStateError(f"Symlink/junction patch target: {key}")
        return path

    def snapshot(self, key: str, *, root: Path | None = None) -> Snapshot:
        path = self.target(key, root=root)
        try:
            info = path.stat()
        except FileNotFoundError:
            return Snapshot(None)
        if not stat.S_ISREG(info.st_mode):
            raise PatchStateError(f"Patch target is not a regular file: {key}")
        return Snapshot(
            path.read_bytes(), _mode(info.st_mode), (info.st_atime_ns, info.st_mtime_ns)
        )

    def write(self, key: str, snapshot: Snapshot):
        """Replace only this source file. Used by commit and recovery."""
        path = self.target(key)
        if snapshot.data is None:
            path.unlink(missing_ok=True)
            return
        _atomic_write(path, snapshot.data, mode=snapshot.mode, times=snapshot.times)

    def _object(self, data: bytes) -> str:
        digest = _digest(data)
        path = self.directory / "objects" / digest
        if path.exists():
            self._read_object(digest)
            return digest
        _atomic_write(path, data)
        return digest

    def _read_object(self, digest: str) -> bytes:
        if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise PatchStateError("Invalid patch-state object reference")
        data = (self.directory / "objects" / digest).read_bytes()
        if _digest(data) != digest:
            raise PatchStateError(f"Corrupt patch-state object: {digest}")
        return data

    def _encode(self, snapshot: Snapshot, *, times: bool = False):
        result = {
            "sha256": self._object(snapshot.data)
            if snapshot.data is not None
            else None,
            "mode": snapshot.mode,
        }
        if times and snapshot.times:
            result["times"] = list(snapshot.times)
        return result

    def _decode(self, item) -> Snapshot:
        if item["mode"] not in (0o644, 0o755):
            raise PatchStateError("Invalid file mode in patch state")
        return Snapshot(
            self._read_object(item["sha256"]) if item["sha256"] is not None else None,
            _mode(item["mode"]),
            tuple(item["times"]) if "times" in item else None,
        )

    def _read_json(self, path: Path):
        if not path.exists():
            return None
        document = json.loads(path.read_text(encoding="utf-8"))
        if (
            document.get("version") != 1
            or document.get("checkout") != str(self.checkout)
            or document.get("patches_dir") != self.owner
        ):
            raise PatchStateError(f"Incompatible patch state: {path}")
        return document

    def _document(self, **fields):
        return {
            "version": 1,
            "checkout": str(self.checkout),
            "patches_dir": self.owner,
            **fields,
        }

    def _save_json(self, path: Path, document):
        _atomic_write(
            path, (json.dumps(document, sort_keys=True) + "\n").encode("utf-8")
        )

    def _restore(self, journal):
        changes = journal["changes"]
        # Check every path before restoring any of them; never erase a new edit.
        for key, item in changes.items():
            if self.snapshot(key) not in (
                self._decode(item["before"]),
                self._decode(item["after"]),
            ):
                raise PatchStateError(
                    f"Interrupted patch update has additional edits in {key}; "
                    f"files preserved, recovery journal: {self.journal}"
                )
        for key, item in changes.items():
            before = self._decode(item["before"])
            if self.snapshot(key) != before:
                self.write(key, before)
        if journal["previous_manifest"] is None:
            self.manifest.unlink(missing_ok=True)
        else:
            self._save_json(self.manifest, journal["previous_manifest"])
        self.journal.unlink()

    def load(self):
        pending = self._read_json(self.journal)
        if pending:
            if self.dry_run:
                raise PatchStateError(
                    f"Interrupted patch update needs recovery: {self.journal}; "
                    "run the patch step without dry-run"
                )
            completed = self._read_json(self.manifest) == pending["next_manifest"]
            if completed and all(
                self.snapshot(key) == self._decode(item["after"])
                for key, item in pending["changes"].items()
            ):
                self.journal.unlink()
            else:
                self._restore(pending)
        document = self._read_json(self.manifest)
        if document:
            for key, item in document["patches"].items():
                self.target(key)
                self.records[key] = Record(
                    self._read_object(item["patch_sha256"]),
                    item["base_commit"],
                    self._decode(item["before"]),
                    self._decode(item["after"]),
                    item.get("prerequisite_sha256", ""),
                )
        pin = self.patches.parent / "BASE_COMMIT"
        ref = pin.read_text().strip() if pin.is_file() else "HEAD"
        result = _git(self.checkout, "rev-parse", "--verify", f"{ref}^{{commit}}")
        if result.returncode:
            raise PatchStateError(f"Cannot resolve Chromium patch baseline: {ref}")
        self.base_commit = result.stdout.decode().strip()
        self._load_prerequisites()

    def _load_prerequisites(self):
        """Recognize declared series changes on files also owned by our patches.

        Series are still applied by their own build step. Reconstructing their
        contribution here lets us verify/preserve it, including --skip builds.
        """
        series = self.patches.parent / "series_patches"
        if not series.is_dir():
            return
        from ..steps.patches.series_patches import get_series_files, parse_series

        for listing in get_series_files(series):
            for name in parse_series(listing):
                path = (series / name).resolve()
                if not path.is_relative_to(series.resolve()):
                    raise PatchStateError(f"Unsafe prerequisite patch path: {name}")
                patch = path.read_bytes()
                result = _git(
                    self.sandbox, "apply", "--numstat", "-z", "-p1", data=patch
                )
                rows = result.stdout.rstrip(b"\0").split(b"\0")
                if result.returncode or any(
                    len(row.split(b"\t", 2)) != 3 for row in rows
                ):
                    raise PatchStateError(f"Cannot inspect prerequisite patch: {name}")
                for row in rows:
                    key = row.split(b"\t", 2)[2].decode("utf-8")
                    self.target(key)
                    self.prerequisites.setdefault(key, []).append(patch)

    def prerequisite_digest(self, key: str) -> str:
        patches = self.prerequisites.get(key, [])
        return _digest("".join(_digest(p) for p in patches).encode()) if patches else ""

    def validate_patch(self, key: str, patch: bytes):
        self.target(key)
        result = _git(self.sandbox, "apply", "--numstat", "-z", "-p1", data=patch)
        rows = result.stdout.rstrip(b"\0").split(b"\0")
        if result.returncode or len(rows) != 1:
            raise PatchStateError(f"Invalid or multiple-target patch: {key}")
        columns = rows[0].split(b"\t", 2)
        if len(columns) != 3 or columns[2].decode("utf-8") != key:
            raise PatchStateError(f"Patch target does not match its path: {key}")
        # File snapshots cannot safely represent symlinks, submodules or renames.
        header = patch.split(b"@@", 1)[0]
        if re.search(
            rb"(?:^|\n)(?:old mode|new mode|new file mode|deleted file mode) (?:120000|160000)",
            header,
        ):
            raise PatchStateError(f"Unsupported symlink/submodule patch: {key}")
        if b"rename from " in header or b"copy from " in header:
            raise PatchStateError(f"Unsupported rename/copy patch: {key}")

    def base(self, key: str) -> Snapshot:
        result = _git(self.checkout, "ls-tree", self.base_commit, "--", key)
        if result.returncode:
            raise PatchStateError(f"Cannot read baseline for {key}")
        if not result.stdout:
            return Snapshot(None)
        mode, kind, blob = result.stdout.split(b"\t", 1)[0].split()
        if kind != b"blob" or mode not in (b"100644", b"100755"):
            raise PatchStateError(f"Unsupported baseline file: {key}")
        data = _git(self.checkout, "cat-file", "blob", blob.decode())
        if data.returncode:
            raise PatchStateError(f"Cannot read baseline contents: {key}")
        return Snapshot(data.stdout, _mode(int(mode, 8)))

    def _seed(self, key: str, base: Snapshot):
        path = self.target(key, root=self.sandbox)
        if base.data is None:
            path.unlink(missing_ok=True)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(base.data)
            os.chmod(path, base.mode)

    def series_base(self, key: str, raw: Snapshot) -> Snapshot:
        self._seed(key, raw)
        for patch in self.prerequisites.get(key, []):
            result = _git(
                self.sandbox,
                "apply",
                "--ignore-whitespace",
                "--whitespace=nowarn",
                "-p1",
                f"--include={key}",
                data=patch,
            )
            if result.returncode:
                # The series step also uses three-way merging for old context.
                # Copy its original blobs into the sandbox and merge there;
                # neither this index nor any conflict markers reach Chromium.
                for old in re.findall(rb"(?m)^index ([0-9a-f]+)\.\.", patch):
                    if not old.strip(b"0"):
                        continue
                    blob = _git(self.checkout, "cat-file", "blob", old.decode())
                    if blob.returncode == 0:
                        copied = _git(
                            self.sandbox,
                            "hash-object",
                            "-w",
                            "--stdin",
                            data=blob.stdout,
                        )
                        if copied.returncode:
                            raise PatchStateError(
                                f"Cannot copy series baseline blob for {key}"
                            )
                indexed = _git(self.sandbox, "add", "--", key)
                if indexed.returncode:
                    raise PatchStateError(
                        f"Cannot index series baseline in sandbox for {key}"
                    )
                result = _git(
                    self.sandbox,
                    "apply",
                    "--3way",
                    "--ignore-whitespace",
                    "--whitespace=nowarn",
                    "-p1",
                    f"--include={key}",
                    data=patch,
                )
                if result.returncode:
                    raise PatchStateError(
                        f"Cannot reconstruct series baseline for {key}"
                    )
        rendered = self.snapshot(key, root=self.sandbox)
        return Snapshot(rendered.data, rendered.mode)

    def render(self, key: str, patch: bytes, base: Snapshot) -> Snapshot:
        self._seed(key, base)
        result = _git(
            self.sandbox,
            "apply",
            "--ignore-whitespace",
            "--whitespace=nowarn",
            "-p1",
            data=patch,
        )
        if result.returncode:
            raise PatchStateError(
                f"Cannot apply patch to verified baseline for {key}: "
                + result.stderr.decode("utf-8", errors="replace").strip()
            )
        rendered = self.snapshot(key, root=self.sandbox)
        return Snapshot(rendered.data, rendered.mode)

    @staticmethod
    def equivalent(left: Snapshot, right: Snapshot) -> bool:
        # Git checkout may convert LF to CRLF. No other whitespace is ignored.
        def normalized(data):
            if data is None or b"\0" in data:
                return data
            try:
                data.decode("utf-8")
            except UnicodeDecodeError:
                return data
            return data.replace(b"\r\n", b"\n")

        return left.mode == right.mode and normalized(left.data) == normalized(
            right.data
        )

    def historical_match(self, key: str, actual: Snapshot, base: Snapshot) -> bool:
        top = _git(self.patches, "rev-parse", "--show-toplevel")
        if top.returncode:
            return False
        repository = Path(top.stdout.decode().strip())
        relative = (self.patches / key).relative_to(repository).as_posix()
        history = _git(repository, "log", "--format=%H", "--", relative)
        if history.returncode:
            return False
        pin = (self.patches.parent / "BASE_COMMIT").relative_to(repository).as_posix()
        seen: set[str] = set()
        for commit in history.stdout.decode().splitlines():
            old_pin = _git(repository, "show", f"{commit}:{pin}")
            if (
                old_pin.returncode == 0
                and old_pin.stdout.decode().strip() != self.base_commit
            ):
                continue
            old = _git(repository, "show", f"{commit}:{relative}")
            if old.returncode or _digest(old.stdout) in seen:
                continue
            seen.add(_digest(old.stdout))
            try:
                self.validate_patch(key, old.stdout)
                expected = self.render(key, old.stdout, base)
            except PatchStateError:
                continue
            if self.equivalent(actual, expected):
                return True
        return False

    def plan(self, key: str, patch: bytes, *, reset_to: str | None = None) -> Change:
        actual = self.snapshot(key)
        previous = self.records.get(key)
        prerequisites = self.prerequisite_digest(key)
        same_prerequisites = not previous or previous.prerequisites == prerequisites
        if reset_to:
            result = _git(
                self.checkout, "rev-parse", "--verify", f"{reset_to}^{{commit}}"
            )
            if result.returncode:
                raise PatchStateError(f"Cannot resolve reset baseline: {reset_to}")
            self.base_commit = result.stdout.decode().strip()
        if (
            previous
            and previous.patch == patch
            and previous.base_commit == self.base_commit
            and actual == previous.after
            and same_prerequisites
            and not reset_to
        ):
            return Change(key, actual, actual, previous, "Already applied")
        self.validate_patch(key, patch)
        raw = self.base(key)
        recorded_baseline = (
            previous and previous.base_commit == self.base_commit and same_prerequisites
        )
        bases = [previous.before] if previous and recorded_baseline else [raw]
        if prerequisites and not recorded_baseline:
            try:
                bases.append(self.series_base(key, raw))
            except PatchStateError:
                # Some upstream releases already include the series change.
                # The raw candidate is still usable only after full matching.
                pass
        candidates = []
        errors = []
        for base in bases:
            try:
                candidates.append((base, self.render(key, patch, base)))
            except PatchStateError as error:
                errors.append(error)
        if not candidates:
            raise errors[0]

        def change(base, desired, action):
            return Change(
                key,
                actual,
                desired,
                Record(patch, self.base_commit, base, desired, prerequisites),
                action,
            )

        for base, desired in candidates:
            if self.equivalent(actual, desired):
                return change(base, actual, "Already applied")
            if reset_to or self.equivalent(actual, base):
                return change(base, desired, "Applied")
        if previous:
            if not same_prerequisites:
                raise PatchStateError(
                    f"Series prerequisites changed for {key}; synchronize series "
                    "patches before upgrading this recorded file. Files preserved."
                )
            if actual == previous.after:
                base, desired = candidates[0]
                return change(base, desired, "Updated")
            raise PatchStateError(
                f"Additional modifications in {key}; refusing to overwrite"
            )
        for base, desired in candidates:
            if self.historical_match(key, actual, base):
                return change(base, desired, "Updated from history")
        raise PatchStateError(
            f"Cannot verify old patch state for {key}; additional edits or "
            "missing local Git history. Files preserved."
        )

    def removed(self, key: str) -> Change:
        previous = self.records[key]
        actual = self.snapshot(key)
        if previous.prerequisites != self.prerequisite_digest(key):
            raise PatchStateError(
                f"Series prerequisites changed for removed patch {key}; files preserved"
            )
        baseline = self.base(key)
        if self.prerequisites.get(key):
            baseline = self.series_base(key, baseline)
        if actual not in (previous.after, previous.before, baseline):
            raise PatchStateError(
                f"Additional modifications in removed patch {key}; files preserved"
            )
        return Change(key, actual, baseline, None, "Removed obsolete patch")

    def commit(self, changes: list[Change]):
        if self.dry_run:
            return
        records = dict(self.records)
        for change in changes:
            if self.snapshot(change.key) != change.before:
                raise PatchStateError(
                    f"File changed during patch preparation: {change.key}"
                )
            if change.record is None:
                records.pop(change.key, None)
            else:
                records[change.key] = change.record
        if (
            records == self.records
            and self.manifest.exists()
            and all(c.before == c.after for c in changes)
        ):
            return
        entries = {
            key: {
                "patch_sha256": self._object(record.patch),
                "base_commit": record.base_commit,
                "prerequisite_sha256": record.prerequisites,
                "before": self._encode(record.before),
                "after": self._encode(record.after),
            }
            for key, record in records.items()
        }
        document = self._document(patches=entries)
        previous = self._read_json(self.manifest)
        if document == previous and all(c.before == c.after for c in changes):
            return
        journal = self._document(
            previous_manifest=previous,
            next_manifest=document,
            changes={
                c.key: {
                    "before": self._encode(c.before, times=True),
                    "after": self._encode(c.after),
                }
                for c in changes
                if c.before != c.after
            },
        )
        self._save_json(self.journal, journal)
        try:
            for change in changes:
                if change.before != change.after:
                    if self.snapshot(change.key) != change.before:
                        raise PatchStateError(
                            f"File changed during patch update: {change.key}"
                        )
                    self.write(change.key, change.after)
            self._save_json(self.manifest, document)
            self.journal.unlink()
        except BaseException as error:
            try:
                self._restore(journal)
            except Exception as recovery_error:
                raise PatchStateError(
                    f"Patch update failed ({error}); restoration incomplete "
                    f"({recovery_error}). Recovery journal: {self.journal}"
                ) from recovery_error
            raise

"""Non-interactive batch application of chromium_patches/.

The build pipeline's patch step handles pristine and incremental trees;
patches apply cleanly, are already present, or fail loudly. Interactive
conflict workflows belong to the Rust bpatch tool — runners must never
need it, so this stays in Python.
"""

from pathlib import Path
from typing import TYPE_CHECKING, List, Optional, Tuple

from ..lib.utils import log_info, log_error, log_success, log_warning
from .extract.utils import run_git_command
from .incremental import PatchSession

if TYPE_CHECKING:
    from ..core.context import Context


def file_exists_in_commit(file_path: str, commit: str, chromium_src: Path) -> bool:
    """Check if file exists in a commit."""
    result = run_git_command(
        ["git", "cat-file", "-e", f"{commit}:{file_path}"],
        cwd=chromium_src,
    )
    return result.returncode == 0


def reset_file_to_commit(file_path: str, commit: str, chromium_src: Path) -> bool:
    """Reset a single file to a specific commit state."""
    result = run_git_command(
        ["git", "checkout", commit, "--", file_path],
        cwd=chromium_src,
    )
    return result.returncode == 0


# Marker files annotate a patch path (deleted/binary/renamed upstream) and
# are never applied; the doctor maps them back onto their base path.
MARKER_SUFFIXES = (".deleted", ".binary", ".rename")

METADATA_ROOT_FILES = (
    ".features.yaml",
    ".store.yaml",
    "features.yaml",
    "store.yaml",
)


def find_patch_files(patches_dir: Path) -> List[Path]:
    """Find all valid patch files in a directory.

    Args:
        patches_dir: Directory to search for patches

    Returns:
        List of patch file paths, sorted
    """
    if not patches_dir.exists():
        return []

    return sorted(
        [
            p
            for p in patches_dir.rglob("*")
            if p.is_file()
            and not p.name.endswith(MARKER_SUFFIXES)
            and not p.name.startswith(".")
            and str(p.relative_to(patches_dir)) not in METADATA_ROOT_FILES
        ]
    )


def check_patch_applies(
    patch_path: Path, chromium_src: Path
) -> Tuple[bool, Optional[str]]:
    """Quiet dry-run of one patch (git apply --check); never modifies the tree."""
    result = run_git_command(
        ["git", "apply", "--check", "-p1", str(patch_path)], cwd=chromium_src
    )
    if result.returncode == 0:
        return True, None
    return False, result.stderr


def _patch_is_applied(patch_path: Path, chromium_src: Path) -> bool:
    """Check the working tree without changing files or the Git index."""
    result = run_git_command(
        [
            "git",
            "apply",
            "--check",
            "--reverse",
            "--ignore-whitespace",
            "-p1",
            str(patch_path),
        ],
        cwd=chromium_src,
    )
    return result.returncode == 0


def apply_single_patch(
    patch_path: Path,
    chromium_src: Path,
    dry_run: bool = False,
    relative_to: Optional[Path] = None,
    reset_to: Optional[str] = None,
) -> Tuple[bool, Optional[str]]:
    """Apply a single patch file.

    Args:
        patch_path: Path to the patch file
        chromium_src: Chromium source directory
        dry_run: If True, only check if patch would apply
        relative_to: Base path for displaying relative paths (optional)
        reset_to: Commit to reset file to before applying (optional)

    Returns:
        Tuple of (success: bool, error_message: Optional[str])
    """
    patches_dir = relative_to or next(
        (parent for parent in patch_path.parents if parent.name == "chromium_patches"),
        patch_path.parent,
    )
    applied, failed, error = _apply_verified(
        [(patch_path, patch_path.relative_to(patches_dir).as_posix())],
        chromium_src,
        patches_dir,
        dry_run=dry_run,
        reset_to=reset_to,
    )
    return (True, None) if applied and not failed else (False, error)


def _apply_verified(
    patch_list,
    chromium_src,
    patches_dir,
    *,
    dry_run=False,
    reset_to=None,
    remove_obsolete=False,
):
    session = None
    last_error = None
    try:
        session = PatchSession(chromium_src, patches_dir, dry_run=dry_run)
        session.load()
        changes = []
        failed = []
        keys = set()
        for index, (patch_path, _) in enumerate(patch_list, 1):
            key = patch_path.relative_to(patches_dir).as_posix()
            keys.add(key)
            if index == 1 or index % 50 == 0:
                log_info(f"Verifying patch {index}/{len(patch_list)}: {key}")
            try:
                changes.append(
                    session.plan(key, patch_path.read_bytes(), reset_to=reset_to)
                )
            except Exception as error:
                last_error = str(error)
                log_error(f"  Failed: {key}: {error}")
                failed.append(key)
        if remove_obsolete:
            for key in sorted(session.records.keys() - keys):
                try:
                    changes.append(session.removed(key))
                except Exception as error:
                    last_error = str(error)
                    log_error(f"  Failed: {key}: {error}")
                    failed.append(key)
        if failed:
            log_error("Patch verification failed; no patch files were changed.")
            return 0, failed, last_error
        session.commit(changes)
        for change in changes:
            action = change.action
            if dry_run and action != "Already applied":
                action = {
                    "Applied": "Would apply",
                    "Updated": "Would update",
                    "Updated from history": "Would update from history",
                    "Removed obsolete patch": "Would remove obsolete patch",
                }[action]
            log_success(f"  {action}: {change.key}")
        return len(patch_list), [], None
    except Exception as error:
        last_error = str(error)
        log_error(f"Patch transaction failed: {error}")
        return 0, [str(item[1]) for item in patch_list] or ["patch state"], last_error
    finally:
        if session:
            session.close()


def create_patch_commit(
    patch_identifier: str, chromium_src: Path, feature_name: Optional[str] = None
) -> bool:
    """Create a git commit after applying a patch.

    Args:
        patch_identifier: Patch name or path for commit message
        chromium_src: Chromium source directory
        feature_name: Optional feature name for commit message

    Returns:
        True if commit was created successfully
    """
    # Stage all changes
    result = run_git_command(["git", "add", "-A"], cwd=chromium_src)
    if result.returncode != 0:
        log_warning("Failed to stage changes for commit")
        return False

    # Create commit message
    if feature_name:
        commit_msg = f"Apply {feature_name}: {Path(patch_identifier).name}"
    else:
        commit_msg = f"Apply patch: {patch_identifier}"

    result = run_git_command(["git", "commit", "-m", commit_msg], cwd=chromium_src)

    if result.returncode == 0:
        log_success(f"📝 Created commit: {commit_msg}")
        return True
    else:
        log_warning("Failed to create commit")
        return False


def process_patch_list(
    patch_list: List[Tuple[Path, str]],
    chromium_src: Path,
    patches_dir: Path,
    dry_run: bool = False,
    interactive: bool = False,
    reset_to: Optional[str] = None,
    remove_obsolete: bool = False,
) -> Tuple[int, List[str]]:
    """Process a list of patches.

    Args:
        patch_list: List of (patch_path, display_name) tuples
        chromium_src: Chromium source directory
        patches_dir: Base directory for relative path display
        dry_run: Only check if patches would apply
        interactive: Ask for confirmation before each patch
        reset_to: Commit to reset files to before applying (optional)

    Returns:
        Tuple of (applied_count, failed_list)
    """
    if not interactive:
        applied, failed, _ = _apply_verified(
            patch_list,
            chromium_src,
            patches_dir,
            dry_run=dry_run,
            reset_to=reset_to,
            remove_obsolete=remove_obsolete,
        )
        return applied, failed

    applied = 0
    failed = []
    skipped = 0

    total = len(patch_list)

    for i, (patch_path, display_name) in enumerate(patch_list, 1):
        if interactive and not dry_run:
            # Show patch info and ask for confirmation
            log_info(f"\n{'=' * 60}")
            log_info(f"Patch {i}/{total}: {display_name}")
            log_info(f"{'=' * 60}")

            while True:
                choice = input(
                    "\nOptions:\n  1) Apply this patch\n  2) Skip this patch\n  3) Stop patching\nChoice (1-3): "
                ).strip()

                if choice == "1":
                    break  # Apply the patch
                elif choice == "2":
                    log_warning(f"⏭️  Skipping patch: {display_name}")
                    skipped += 1
                    continue  # Skip to next patch
                elif choice == "3":
                    log_info(
                        f"Stopped. Applied: {applied}, Failed: {len(failed)}, Skipped: {skipped}"
                    )
                    return applied, failed
                else:
                    log_error("Invalid choice. Please enter 1, 2, or 3.")

        if not patch_path.exists():
            log_warning(f"  Patch not found: {display_name}")
            failed.append(display_name)
            continue

        # Apply the patch
        success, error = apply_single_patch(
            patch_path, chromium_src, dry_run, patches_dir, reset_to
        )

        if success:
            applied += 1
        else:
            failed.append(display_name)

            if interactive and not dry_run:
                # Interactive error handling
                log_error("\n" + "=" * 60)
                log_error(f"Patch {display_name} failed to apply")

                while True:
                    choice = input(
                        "\nOptions:\n  1) Continue with next patch\n  2) Abort\n  3) Fix manually and continue\nChoice (1-3): "
                    ).strip()

                    if choice == "1":
                        break  # Continue to next patch
                    elif choice == "2":
                        raise RuntimeError(f"Aborted at patch: {display_name}")
                    elif choice == "3":
                        input("Fix the issue manually, then press Enter to continue...")
                        applied += 1  # Count as applied since user fixed it
                        failed.pop()  # Remove from failed list
                        break
                    else:
                        log_error("Invalid choice.")

    return applied, failed


def apply_all_patches(
    build_ctx: "Context",
    dry_run: bool = False,
    interactive: bool = False,
    reset_to: Optional[str] = None,
) -> Tuple[int, List[str]]:
    """Apply every patch under chromium_patches/ in sorted order.

    Returns (applied_count, failed_list); the pipeline step treats a
    non-empty failed list as a build failure.
    """
    patches_dir = build_ctx.get_patches_dir()

    if not patches_dir.exists():
        log_warning(f"Patches directory does not exist: {patches_dir}")
        return 0, []

    patch_files = find_patch_files(patches_dir)

    if not patch_files:
        log_warning("No patch files found; checking for obsolete recorded patches")

    log_info(f"Found {len(patch_files)} patches")

    if dry_run:
        log_info("DRY RUN - No changes will be made")

    patch_list = [(p, p.relative_to(patches_dir).as_posix()) for p in patch_files]

    applied, failed = process_patch_list(
        patch_list,
        build_ctx.chromium_src,
        patches_dir,
        dry_run,
        interactive,
        reset_to=reset_to,
        remove_obsolete=True,
    )

    log_info(f"\nSummary: {applied} applied, {len(failed)} failed")

    if failed:
        log_error("Failed patches:")
        for p in failed:
            log_error(f"  - {p}")

    return applied, failed

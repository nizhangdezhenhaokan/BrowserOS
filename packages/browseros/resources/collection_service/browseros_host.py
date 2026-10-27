"""Apply browser-owned writable paths after the service loads its configuration."""

import os
from pathlib import Path


def configure() -> None:
    # Capture these before runtime_paths applies local/remote environment data.
    state = Path(os.environ["BROWSEROS_COLLECTION_STATE_DIR"])
    logs = Path(os.environ["BROWSEROS_COLLECTION_LOG_DIR"])
    if not state.is_absolute() or not logs.is_absolute():
        raise ValueError("Browser-owned collection paths must be absolute")

    import runtime_paths

    runtime_paths.DATA_PATH = state / "data"
    runtime_paths.DATA_PATH.mkdir(parents=True, exist_ok=True)
    logs.mkdir(parents=True, exist_ok=True)
    os.environ.update(
        {
            "FINANCE_AGENT_LOGGING_LOG_DIR": str(logs),
            "FINANCE_AGENT_LOGGING_FILE_NAME": "collection.log",
            "FINANCE_AGENT_LOGGING_MAX_BYTES": str(10 * 1024 * 1024),
            "FINANCE_AGENT_LOGGING_BACKUP_COUNT": "5",
            "FINANCE_AGENT_LOGGING_RETENTION_DAYS": "14",
            "FINANCE_AGENT_LOGGING_CONSOLE": "false",
            "FINANCE_AGENT_LOGGING_CAPTURE_PRINT": "true",
            "FINANCE_AGENT_REMOTE_LOGGING_SPOOL_DIR": str(logs / "remote"),
            "ARTIFACT_DIR": str(state / "data" / "artifacts"),
        }
    )

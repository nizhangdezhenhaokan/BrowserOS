"""Apply browser-owned writable paths after the service loads its configuration."""

import os
import json
import logging
import threading
from contextlib import contextmanager
from pathlib import Path


# Browser-owned service process only; never serialize this registry. The Job
# Object stops the service and its workers when the browser process exits.
_secrets: set[str] = set()
_secrets_lock = threading.Lock()
_privacy_installed = False


def _register_credentials(body: bytes) -> None:
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeError):
        return
    if not isinstance(payload, dict):
        return
    with _secrets_lock:
        for key in ("account", "password"):
            value = payload.get(key)
            if isinstance(value, str) and value:
                for variant in {value, value.strip()} - {""}:
                    _secrets.add(variant)
                    _secrets.add(json.dumps(variant, ensure_ascii=True)[1:-1])
                    _secrets.add(json.dumps(variant, ensure_ascii=False)[1:-1])


def redact_credentials(value: object) -> str:
    text = str(value)
    with _secrets_lock:
        secrets = sorted(_secrets, key=len, reverse=True)
    for secret in secrets:
        text = text.replace(secret, "[REDACTED]")
    return text


def _install_log_privacy() -> None:
    global _privacy_installed
    if _privacy_installed:
        return
    import remote_logging

    original_format = logging.Formatter.format
    original_redact = remote_logging._redact
    original_context = remote_logging.remote_log_context

    def private_format(formatter, record):
        # Apply after formatting, covering message arguments and exceptions.
        return redact_credentials(original_format(formatter, record))

    @contextmanager
    def private_context(*, client_id, request_id="", scenario=""):
        # All collection scenarios previously used the raw login as client_id.
        # Keep task correlation through request_id, never persist the login.
        with original_context(
            client_id=redact_credentials(client_id),
            request_id=request_id,
            scenario=scenario,
        ):
            yield

    logging.Formatter.format = private_format
    remote_logging._redact = lambda value: original_redact(redact_credentials(value))
    remote_logging.remote_log_context = private_context
    _privacy_installed = True


class _CredentialPrivacyMiddleware:
    """Register secret values before validation, queueing or business logging."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") != "POST":
            return await self.app(scope, receive, send)
        messages = []
        body = bytearray()
        while True:
            message = await receive()
            messages.append(message)
            if message["type"] != "http.request":
                break
            body.extend(message.get("body", b""))
            if len(body) > 1024 * 1024:
                await send({"type": "http.response.start", "status": 413, "headers": []})
                await send({"type": "http.response.body", "body": b"Request too large"})
                return
            if not message.get("more_body", False):
                break
        _register_credentials(body)

        async def replay():
            if messages:
                return messages.pop(0)
            return await receive()

        return await self.app(scope, replay, send)


def protect_credentials(app) -> None:
    app.add_middleware(_CredentialPrivacyMiddleware)


def configure() -> None:
    # Capture these before runtime_paths applies local/remote environment data.
    state = Path(os.environ["BROWSEROS_COLLECTION_STATE_DIR"])
    logs = Path(os.environ["BROWSEROS_COLLECTION_LOG_DIR"])
    if not state.is_absolute() or not logs.is_absolute():
        raise ValueError("Browser-owned collection paths must be absolute")

    import runtime_paths

    _install_log_privacy()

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

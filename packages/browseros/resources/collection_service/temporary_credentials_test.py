import asyncio
import io
import json
import logging
import sys
import types
import unittest
from contextlib import contextmanager
from unittest import mock

import browseros_host as host


class CredentialPrivacyTest(unittest.TestCase):
    def setUp(self):
        host._secrets.clear()
        self.addCleanup(host._secrets.clear)

    def test_chunked_request_is_unchanged_for_executor_and_secrets_are_registered(self):
        body = json.dumps({"account": "fixture-account-201", "password": " 密码\\fixture-202 ", "scenario": "finance"}).encode()
        received = []
        incoming = iter([
            {"type": "http.request", "body": body[:10], "more_body": True},
            {"type": "http.request", "body": body[10:]},
        ])

        async def receive():
            return next(incoming)

        async def app(scope, receive, send):
            received.extend([await receive(), await receive()])
            self.assertEqual(host.redact_credentials("fixture-account-201"), "[REDACTED]")

        asyncio.run(host._CredentialPrivacyMiddleware(app)({"type": "http", "method": "POST"}, receive, None))
        self.assertEqual(b"".join(message["body"] for message in received), body)
        self.assertNotIn("fixture-202", host.redact_credentials(body.decode()))

    def test_local_exception_and_remote_context_never_contain_registered_values(self):
        host._register_credentials(b'{"account":"fixture-account-301","password":"fixture-password-302"}')
        contexts = []

        @contextmanager
        def remote_context(**values):
            contexts.append(values)
            yield

        fake = types.SimpleNamespace(_redact=str, remote_log_context=remote_context)
        original = logging.Formatter.format
        self.addCleanup(setattr, logging.Formatter, "format", original)
        self.addCleanup(setattr, host, "_privacy_installed", False)
        with mock.patch.dict(sys.modules, {"remote_logging": fake}):
            host._install_log_privacy()
        stream = io.StringIO()
        logger = logging.Logger("privacy-fixture")
        handler = logging.StreamHandler(stream)
        handler.setFormatter(logging.Formatter("%(message)s"))
        logger.addHandler(handler)
        try:
            raise ValueError("fixture-password-302")
        except ValueError:
            logger.exception("login %s", "fixture-account-301")
        with fake.remote_log_context(client_id="fixture-account-301", request_id="task-1"):
            pass
        for secret in ("fixture-account-301", "fixture-password-302"):
            self.assertNotIn(secret, stream.getvalue())
            self.assertNotIn(secret, fake._redact(secret))
        self.assertEqual(contexts, [{"client_id": "[REDACTED]", "request_id": "task-1", "scenario": ""}])

    def test_large_bodies_are_rejected_without_running_business_code(self):
        sent = []

        async def receive():
            return {"type": "http.request", "body": b"x" * (1024 * 1024 + 1)}

        async def send(message):
            sent.append(message)

        async def app(*args):
            self.fail("oversized input reached business code")

        asyncio.run(host._CredentialPrivacyMiddleware(app)({"type": "http", "method": "POST"}, receive, send))
        self.assertEqual(sent[0]["status"], 413)


if __name__ == "__main__":
    unittest.main()

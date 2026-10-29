"""Offline HTTP/CLI behavior tests; never call the deployed RAG service."""

from __future__ import annotations

import contextlib
import http.server
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "caiwu_rag.py"
SPEC = importlib.util.spec_from_file_location("caiwu_rag", SCRIPT)
RAG = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RAG)

ROW_ID = "2103048839692328962_excel_13"
FILE_ID = 2103048839692328962


def answered():
    return {
        "status": "answered",
        "answer": "仅用于测试的回答，不代表实际制度。",
        "session_id": None,
        "retrieved": [
            {
                "row_id": ROW_ID,
                "file_id": FILE_ID,
                "file_name": "模拟差旅费.xlsx",
                "chapter": "模拟章节",
                "clause": "模拟条款",
                "sheet_name": "模拟工作表",
                "row_number": 13,
                "answer": "模拟原文",
            }
        ],
    }


class Fixture:
    def __init__(self):
        self.calls = []
        self.status = 200
        self.headers = {}
        self.payload = answered()
        self.raw = None
        self.delay = 0
        self.drop = False
        fixture = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_GET(self):
                self.respond()

            def do_POST(self):
                self.respond()

            def respond(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                fixture.calls.append(
                    (self.command, self.path, json.loads(raw) if raw else None)
                )
                if fixture.drop:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.connection.close()
                    return
                if fixture.delay:
                    time.sleep(fixture.delay)
                data = fixture.raw
                if data is None:
                    data = json.dumps(fixture.payload, ensure_ascii=False).encode(
                        "utf-8"
                    )
                try:
                    self.send_response(fixture.status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    for key, value in fixture.headers.items():
                        self.send_header(key, value)
                    self.end_headers()
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = "http://127.0.0.1:" + str(self.server.server_address[1])
        self.thread = threading.Thread(
            target=lambda: self.server.serve_forever(poll_interval=0.01), daemon=True
        )
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


class RagClientTest(unittest.TestCase):
    def setUp(self):
        self.http = Fixture()
        self.addCleanup(self.http.close)
        self.client = RAG.RagClient(self.http.url, timeout=1)

    def expect_error(self, status, operation):
        with self.assertRaises(RAG.SkillError) as raised:
            operation()
        self.assertEqual(raised.exception.result["status"], status)
        return raised.exception.result

    def test_ask_preserves_question_citations_and_exact_ids(self):
        result = self.client.ask('  中文问题：含空格 & 引号 "测试"  ')
        self.assertTrue(result["success"])
        self.assertEqual(result["status"], "answered")
        self.assertEqual(result["retrieved"][0]["file_id"], str(FILE_ID))
        self.assertEqual(result["retrieved"][0]["clause"], "模拟条款")
        self.assertEqual(
            self.http.calls,
            [
                (
                    "POST",
                    "/api/query",
                    {"query": '中文问题：含空格 & 引号 "测试"', "return_debug": False},
                )
            ],
        )
        self.assertIsNone(result["session_id"])

    def test_ask_adds_individual_download_links_without_fetching_files(self):
        self.http.payload["retrieved"] = [
            {"file_name": "差旅费办法.pdf", "download_url_suffix": "?fileKey=docs/差旅费 办法.pdf"},
            {"file_name": "报销.xlsx", "download_url_suffix": "?fileKey=docs/a%20%26%20b.xlsx"},
            {"file_name": "旧文件.docx", "download_url_suffix": "", "download_url": "https://untrusted.test/file"},
        ]
        result = self.client.ask("模拟问题")
        first, second, legacy = result["retrieved"]
        self.assertEqual(urllib.parse.parse_qs(urllib.parse.urlsplit(first["download_url"]).query)["fileKey"][0], "docs/差旅费 办法.pdf")
        self.assertEqual(second["download_url"], RAG.OBS_DOWNLOAD_PREFIX + "?fileKey=docs/a%20%26%20b.xlsx")
        self.assertNotIn("download_url", legacy)
        self.assertEqual(len(self.http.calls), 1)
        self.assertEqual(self.http.calls[0][0], "POST")

    def test_invalid_source_suffix_does_not_invalidate_an_answer(self):
        for suffix in [None, "", "https://untrusted.test/", "?fileKey=", "?fileKey=a&fileKey=b", "?fileKey=a#b", "?fileKey=a%00b"]:
            item = RAG.source_with_download_url({"file_name": "原文件.pdf", "download_url_suffix": suffix})
            self.assertEqual(item["file_name"], "原文件.pdf")
            self.assertNotIn("download_url", item)

    def test_clarify_and_no_match_are_successful_business_outcomes(self):
        for status in ("clarify", "no_match"):
            with self.subTest(status=status):
                self.http.payload = {
                    "status": status,
                    "answer": "请补充具体场景",
                    "retrieved": [],
                }
                result = self.client.ask("模拟问题")
                self.assertTrue(result["success"])
                self.assertEqual(result["status"], status)

    def test_optional_null_fields_and_missing_citations_do_not_invent_evidence(self):
        self.http.payload = {"status": "no_match", "answer": None, "retrieved": None}
        self.assertEqual(self.client.ask("模拟问题")["retrieved"], [])
        self.http.payload = {"status": "answered", "answer": "模拟回答"}
        result = self.client.ask("模拟问题")
        self.assertEqual(result["retrieved"], [])

    def test_session_is_opt_in_and_cannot_silently_switch(self):
        self.http.payload["session_id"] = "unique-conversation-A"
        result = self.client.ask("模拟追问", "unique-conversation-A")
        self.assertEqual(result["session_id"], "unique-conversation-A")
        self.assertEqual(self.http.calls[-1][2]["session_id"], "unique-conversation-A")
        self.expect_error("invalid_response", lambda: self.client.ask("另一对话"))

    def test_valid_envelope_is_optional_but_explicit_errors_are_honored(self):
        self.http.payload.update(code=0, success=True)
        self.assertTrue(self.client.ask("模拟问题")["success"])
        self.http.payload = {"code": 1001, "message": "模拟业务错误"}
        result = self.expect_error("service_error", lambda: self.client.ask("模拟问题"))
        self.assertEqual(result["service_code"], 1001)
        self.assertEqual(result["message"], "模拟业务错误")
        self.http.payload = {"code": 0, "success": False}
        self.expect_error("service_error", lambda: self.client.ask("模拟问题"))
        self.http.payload = {"code": False}
        self.expect_error("invalid_response", lambda: self.client.ask("模拟问题"))

    def test_health_checks_shape_and_does_not_return_server_paths(self):
        self.http.payload = {
            "status": "ok",
            "question_collection": "travel_qa_questions",
            "answer_collection": "travel_qa_answers",
            "chroma_dir": "/private/path",
        }
        result = self.client.check()
        self.assertEqual(result["status"], "service_ready")
        self.assertNotIn("chroma_dir", result)
        self.assertEqual(self.http.calls[-1][:2], ("GET", "/health"))
        self.http.payload = {"status": "ok"}
        self.expect_error("invalid_response", self.client.check)

    def test_source_preserves_original_remark_and_ids(self):
        self.http.payload = {
            "id": ROW_ID,
            "answer": "模拟答案列",
            "remark": "模拟材料要求",
            "metadata": {"file_id": FILE_ID, "raw_content": "模拟原表整行"},
        }
        result = self.client.source(ROW_ID)
        self.assertEqual(result["source"]["metadata"]["raw_content"], "模拟原表整行")
        self.assertEqual(result["source"]["remark"], "模拟材料要求")
        self.assertEqual(result["source"]["metadata"]["file_id"], str(FILE_ID))
        self.assertEqual(self.http.calls[-1][:2], ("GET", "/api/slice/" + ROW_ID))
        self.http.payload["id"] = "different-slice"
        self.expect_error("invalid_response", lambda: self.client.source(ROW_ID))

    def test_invalid_source_and_empty_query_never_send_requests(self):
        for row in ("", "..", "../health", "a/b", "a\\b", "a\r\nb", "a b"):
            with self.subTest(row=row):
                self.expect_error("invalid_input", lambda: self.client.source(row))
        self.expect_error("invalid_input", lambda: self.client.ask(" \n "))
        self.expect_error("invalid_input", lambda: self.client.ask("模拟问题", ""))
        self.expect_error(
            "invalid_input", lambda: self.client.ask("x" * RAG.MAX_REQUEST)
        )
        self.assertEqual(self.http.calls, [])

    def test_source_404_is_distinct_from_no_match(self):
        self.http.status = 404
        result = self.expect_error(
            "source_not_found", lambda: self.client.source(ROW_ID)
        )
        self.assertEqual(result["http_status"], 404)

    def test_redirect_is_blocked_without_a_second_request(self):
        self.http.status = 302
        self.http.headers = {"Location": self.http.url + "/api/kb/delete"}
        self.expect_error("redirect_blocked", lambda: self.client.ask("模拟问题"))
        self.assertEqual(len(self.http.calls), 1)
        self.assertEqual(self.http.calls[0][1], "/api/query")

    def test_http_error_does_not_echo_response_body(self):
        self.http.status = 500
        self.http.raw = b"PRIVATE-TRACE-FIXTURE"
        result = self.expect_error("http_error", lambda: self.client.ask("模拟问题"))
        self.assertNotIn("PRIVATE-TRACE-FIXTURE", json.dumps(result))
        self.assertEqual(len(self.http.calls), 1)

    def test_disconnect_does_not_replay_a_query(self):
        self.http.drop = True
        self.expect_error(
            "service_unreachable",
            lambda: self.client.ask("模拟问题", "fixture-session"),
        )
        self.assertEqual(len(self.http.calls), 1)

    def test_timeout_does_not_replay_a_query(self):
        self.http.delay = 0.2
        client = RAG.RagClient(self.http.url, timeout=0.03)
        self.expect_error("request_timeout", lambda: client.ask("模拟问题"))
        self.assertEqual(len(self.http.calls), 1)

    def test_system_proxy_is_bypassed(self):
        with patch.dict(
            os.environ,
            {"HTTP_PROXY": "http://127.0.0.1:1", "http_proxy": "http://127.0.0.1:1"},
        ):
            client = RAG.RagClient(self.http.url, timeout=1)
            self.assertEqual(client.ask("模拟问题")["status"], "answered")

    def test_malformed_and_nonfinite_responses_fail_without_tracebacks(self):
        for raw in (
            b"<html>login</html>",
            b"[]",
            b"\xff",
            b'{"score": NaN}',
            b'{"score": 1e999}',
            b'{"status":"answered","answer":null}',
        ):
            with self.subTest(raw=raw):
                self.http.raw = raw
                self.expect_error(
                    "invalid_response", lambda: self.client.ask("模拟问题")
                )

    def test_unknown_status_and_invalid_retrieved_fail(self):
        for payload in (
            {"status": "new-state"},
            {"status": "answered", "answer": ""},
            {"status": "answered", "answer": "模拟答案", "retrieved": [123]},
        ):
            with self.subTest(payload=payload):
                self.http.payload = payload
                self.expect_error(
                    "invalid_response", lambda: self.client.ask("模拟问题")
                )

    def test_response_size_is_bounded(self):
        self.http.raw = b"x" * (RAG.MAX_RESPONSE + 1)
        self.expect_error("response_too_large", lambda: self.client.ask("模拟问题"))


class CliTest(unittest.TestCase):
    def invoke(self, arguments, **kwargs):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = RAG.main(arguments, **kwargs)
        return code, json.loads(output.getvalue())

    def test_parameter_errors_are_structured_json(self):
        for arguments in (
            [],
            ["ask"],
            ["ask", "--query", ""],
            ["check", "--timeout", "nan"],
            ["check", "--timeout", "0"],
            ["check", "--base-url", "https://user:secret@example.test"],
            ["source", "--row-id", "../health"],
        ):
            with self.subTest(arguments=arguments):
                code, result = self.invoke(arguments)
                self.assertEqual(code, 2)
                self.assertEqual(result["status"], "invalid_input")
                self.assertNotIn("secret", result["message"])

    def test_query_file_has_utf8_bom_support_and_a_size_limit(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "中文 问题.txt"
            path.write_text("模拟中文问题", encoding="utf-8-sig")
            self.assertEqual(RAG.read_query_file(str(path)), "模拟中文问题")
            path.write_bytes(b"x" * (RAG.MAX_REQUEST + 1))
            with self.assertRaises(RAG.SkillError):
                RAG.read_query_file(str(path))

    def test_base_urls_and_timeout_constraints(self):
        for url in (
            "file:///tmp/a",
            "http://host/api/query",
            "http://host/?key=x",
            "http://host/#x",
            "http://host:99999",
            "http://host:0",
            "http://host\n",
        ):
            with self.subTest(url=url), self.assertRaises(RAG.SkillError):
                RAG.RagClient(url)
        for timeout in (0, -1, float("inf"), 601):
            with self.subTest(timeout=timeout), self.assertRaises(RAG.SkillError):
                RAG.RagClient(timeout=timeout)

    def test_standalone_process_uses_environment_address_and_utf8_file(self):
        fixture = Fixture()
        self.addCleanup(fixture.close)
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "问题.txt"
            path.write_text("中文测试 & 空格", encoding="utf-8-sig")
            env = dict(os.environ, CAIWU_RAG_BASE_URL=fixture.url)
            result = subprocess.run(
                [
                    sys.executable,
                    "-I",
                    "-B",
                    str(SCRIPT),
                    "ask",
                    "--query-file",
                    str(path),
                ],
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=10,
                cwd=temporary,
            )
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["retrieved"][0]["file_id"], str(FILE_ID))
        self.assertEqual(fixture.calls[0][2]["query"], "中文测试 & 空格")
        self.assertEqual(result.stderr, "")

    def test_stdin_input_works_without_browser_dependencies(self):
        fixture = Fixture()
        self.addCleanup(fixture.close)
        result = subprocess.run(
            [
                sys.executable,
                "-I",
                "-B",
                str(SCRIPT),
                "ask",
                "--query-file",
                "-",
                "--base-url",
                fixture.url,
            ],
            input="标准输入问题",
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["success"])
        self.assertEqual(fixture.calls[0][2]["query"], "标准输入问题")


if __name__ == "__main__":
    unittest.main()

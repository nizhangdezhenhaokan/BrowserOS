#!/usr/bin/env python3
"""Standalone, standard-library client for the financial RAG query APIs."""

from __future__ import annotations

import argparse
import http.client
import json
import math
import os
from pathlib import Path
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_BASE_URL = "http://10.208.211.248:28000"
OBS_DOWNLOAD_PREFIX = "http://25.75.5.105:30000/dwp-admin-file/download"
MAX_REQUEST = 1024 * 1024
MAX_RESPONSE = 2 * 1024 * 1024
QUERY_STATUSES = {"answered", "clarify", "no_match"}


def source_with_download_url(source):
    result = {key: value for key, value in source.items() if key != "download_url"}
    suffix = source.get("download_url_suffix")
    if (
        not isinstance(suffix, str)
        or not suffix.startswith("?fileKey=")
        or len(suffix) > 16384
        or any(c in "#\\" or ord(c) < 32 or 127 <= ord(c) <= 159 for c in suffix)
    ):
        return result
    params = urllib.parse.parse_qsl(suffix[1:], keep_blank_values=True)
    if len(params) != 1 or params[0][0] != "fileKey" or not params[0][1].strip():
        return result
    if any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in params[0][1]):
        return result
    try:
        result["download_url"] = OBS_DOWNLOAD_PREFIX + urllib.parse.quote(
            suffix, safe=":/?@!$&()*+,;=%-._~"
        )
    except (UnicodeError, ValueError):
        pass
    return result


class SkillError(Exception):
    def __init__(self, status, message, *, exit_code=1, **details):
        super().__init__(message)
        self.exit_code = exit_code
        self.result = {
            "success": False,
            "status": status,
            "message": message,
            **details,
        }


class ArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        raise SkillError("invalid_input", message, exit_code=2)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def invalid_response(message):
    raise SkillError("invalid_response", message)


def normalize_file_ids(value):
    if isinstance(value, list):
        return [normalize_file_ids(item) for item in value]
    if isinstance(value, dict):
        return {
            key: str(item)
            if key == "file_id" and type(item) is int
            else normalize_file_ids(item)
            for key, item in value.items()
        }
    return value


def validate_envelope(payload):
    if not isinstance(payload, dict):
        invalid_response("服务响应必须是 JSON 对象")
    if "code" in payload:
        if type(payload["code"]) is not int:
            invalid_response("服务响应的 code 必须是整数")
        if payload["code"] != 0:
            message = payload.get("message")
            raise SkillError(
                "service_error",
                message[:500]
                if isinstance(message, str)
                else "财务 RAG 服务返回业务错误",
                service_code=payload["code"],
            )
    if "success" in payload and payload["success"] is not True:
        if payload["success"] is not False:
            invalid_response("服务响应的 success 必须是布尔值")
        raise SkillError("service_error", "财务 RAG 服务返回失败状态")


def validate_base_url(value):
    if not isinstance(value, str):
        raise SkillError("invalid_input", "RAG 地址必须是字符串", exit_code=2)
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
    except (ValueError, TypeError):
        raise SkillError("invalid_input", "RAG 地址格式无效", exit_code=2) from None
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
        or any(character.isspace() or ord(character) < 32 for character in value)
        or port == 0
    ):
        raise SkillError(
            "invalid_input",
            "RAG 地址必须是无凭据、无额外路径的 HTTP(S) 服务根地址",
            exit_code=2,
        )
    return value.rstrip("/")


def parse_timeout(value):
    try:
        timeout = float(value)
    except (ValueError, TypeError):
        timeout = math.nan
    if not math.isfinite(timeout) or not 0 < timeout <= 600:
        raise SkillError(
            "invalid_input", "timeout 必须大于 0 且不超过 600 秒", exit_code=2
        )
    return timeout


class RagClient:
    def __init__(self, base_url=DEFAULT_BASE_URL, timeout=120):
        self.base_url = validate_base_url(base_url)
        self.timeout = parse_timeout(timeout)
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), NoRedirect()
        )

    def request(self, method, path, payload=None):
        # Callers select one of the three fixed operations below. No generic
        # URL, admin endpoint, caller-supplied header, or redirect is exposed.
        data = None
        if payload is not None:
            try:
                data = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode(
                    "utf-8"
                )
            except (ValueError, UnicodeError):
                raise SkillError(
                    "invalid_input", "请求必须是有效 UTF-8 JSON", exit_code=2
                ) from None
            if len(data) > MAX_REQUEST:
                raise SkillError("invalid_input", "请求体不能超过 1 MiB", exit_code=2)
        request = urllib.request.Request(
            self.base_url + path,
            data=data,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method=method,
        )
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                raw = response.read(MAX_RESPONSE + 1)
                if response.status != 200:
                    invalid_response("服务没有返回预期的 HTTP 200 响应")
        except urllib.error.HTTPError as error:
            status = error.code
            error.close()
            if 300 <= status < 400:
                raise SkillError(
                    "redirect_blocked", "服务返回重定向，已停止请求", http_status=status
                ) from None
            if status == 404 and path.startswith("/api/slice/"):
                raise SkillError(
                    "source_not_found",
                    "未查到该引用原文，服务端备份可能已清理",
                    http_status=status,
                ) from None
            raise SkillError(
                "http_error", "财务 RAG 接口返回 HTTP 错误", http_status=status
            ) from None
        except urllib.error.URLError as error:
            if isinstance(error.reason, (TimeoutError, socket.timeout)):
                raise SkillError(
                    "request_timeout", "等待财务 RAG 响应超时，未自动重试"
                ) from None
            raise SkillError(
                "service_unreachable", "无法连接财务 RAG，请检查内网连通性及服务地址"
            ) from None
        except (TimeoutError, socket.timeout):
            raise SkillError(
                "request_timeout", "等待财务 RAG 响应超时，未自动重试"
            ) from None
        except (OSError, http.client.HTTPException):
            raise SkillError(
                "service_unreachable", "财务 RAG 连接中断，未自动重试"
            ) from None
        if len(raw) > MAX_RESPONSE:
            raise SkillError(
                "response_too_large", "服务响应超过 2 MiB，未将其作为完整答案"
            )
        try:
            result = json.loads(
                raw.decode("utf-8-sig"),
                parse_constant=self._invalid_constant,
                parse_float=self._finite_float,
            )
            result = normalize_file_ids(result)
        except (ValueError, UnicodeError, RecursionError):
            invalid_response("服务没有返回合法的 UTF-8 JSON")
        validate_envelope(result)
        return result

    @staticmethod
    def _invalid_constant(_value):
        raise ValueError("Non-finite JSON number")

    @staticmethod
    def _finite_float(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("Non-finite JSON number")
        return number

    def check(self):
        data = self.request("GET", "/health")
        if data.get("status") != "ok" or not all(
            isinstance(data.get(key), str) and data[key].strip()
            for key in ("question_collection", "answer_collection")
        ):
            invalid_response("健康响应不符合财务 RAG 服务格式，或服务尚未就绪")
        return {
            "success": True,
            "status": "service_ready",
            "question_collection": data["question_collection"],
            "answer_collection": data["answer_collection"],
        }

    def ask(self, query, session_id=None):
        if not isinstance(query, str) or not query.strip():
            raise SkillError("invalid_input", "问题不能为空", exit_code=2)
        payload = {"query": query.strip(), "return_debug": False}
        if session_id is not None:
            if (
                not isinstance(session_id, str)
                or not session_id.strip()
                or len(session_id) > 256
            ):
                raise SkillError(
                    "invalid_input",
                    "session_id 必须是非空字符串且不超过 256 字符",
                    exit_code=2,
                )
            payload["session_id"] = session_id.strip()
        data = self.request("POST", "/api/query", payload)
        status = data.get("status")
        if not isinstance(status, str) or status not in QUERY_STATUSES:
            invalid_response("问答接口返回未知业务状态")
        answer = data.get("answer", "")
        if answer is None and status != "answered":
            answer = ""
        if not isinstance(answer, str) or (status == "answered" and not answer.strip()):
            invalid_response("问答响应缺少有效的 answer")
        retrieved = data.get("retrieved", [])
        if retrieved is None:
            retrieved = []
        if not isinstance(retrieved, list) or any(
            not isinstance(item, dict) for item in retrieved
        ):
            invalid_response("问答响应的 retrieved 必须是对象数组")
        returned_session = data.get("session_id")
        if returned_session is not None and not isinstance(returned_session, str):
            invalid_response("问答响应的 session_id 格式无效")
        if returned_session is not None and returned_session != payload.get(
            "session_id"
        ):
            invalid_response("服务返回的 session_id 与本次请求不一致")
        return {
            "success": True,
            "status": status,
            "answer": answer,
            "session_id": returned_session,
            "retrieved": [source_with_download_url(item) for item in retrieved],
        }

    def source(self, row_id):
        if (
            not isinstance(row_id, str)
            or not row_id.strip()
            or len(row_id) > 512
            or row_id in {".", ".."}
            or any(c in row_id for c in "/\\")
            or any(ord(c) < 32 or c.isspace() for c in row_id)
        ):
            raise SkillError(
                "invalid_input", "row_id 必须是返回的单个切片标识", exit_code=2
            )
        data = self.request("GET", "/api/slice/" + urllib.parse.quote(row_id, safe=""))
        if data.get("id") != row_id or not isinstance(data.get("metadata"), dict):
            invalid_response("原文响应缺少一致的切片 ID 或 metadata")
        if not any(
            isinstance(value, str) and value.strip()
            for value in (data["metadata"].get("raw_content"), data.get("answer"))
        ):
            invalid_response("原文响应没有可读取的内容")
        return {"success": True, "status": "source_found", "source": data}


def read_query_file(filename):
    try:
        if filename == "-":
            raw = sys.stdin.buffer.read(MAX_REQUEST + 1)
        else:
            with Path(filename).open("rb") as stream:
                raw = stream.read(MAX_REQUEST + 1)
        if len(raw) > MAX_REQUEST:
            raise SkillError("invalid_input", "问题文件不能超过 1 MiB", exit_code=2)
        return raw.decode("utf-8-sig")
    except (OSError, UnicodeError):
        raise SkillError(
            "invalid_input", "无法读取 UTF-8 问题文件或标准输入", exit_code=2
        ) from None


def main(argv=None):
    parser = ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(
        dest="command", required=True, parser_class=ArgumentParser
    )
    for name, timeout, help_text in (
        ("check", 5, "检查财务 RAG 服务"),
        ("ask", 120, "查询财务制度"),
        ("source", 20, "查看命中切片的原文"),
    ):
        command = commands.add_parser(name, help=help_text)
        command.add_argument(
            "--base-url", help="RAG 服务根地址，默认读取 CAIWU_RAG_BASE_URL"
        )
        command.add_argument(
            "--timeout", type=parse_timeout, default=timeout, help="网络等待超时秒数"
        )
        if name == "ask":
            question = command.add_mutually_exclusive_group(required=True)
            question.add_argument("--query", help="用户问题")
            question.add_argument("--query-file", help="UTF-8 问题文件；- 表示标准输入")
            command.add_argument("--session-id", help="可选的当前对话专用 ID；默认单轮")
        elif name == "source":
            command.add_argument(
                "--row-id", required=True, help="问答返回的 retrieved[].row_id"
            )
    try:
        args = parser.parse_args(argv)
        base_url = (
            args.base_url
            if args.base_url is not None
            else os.environ.get("CAIWU_RAG_BASE_URL", DEFAULT_BASE_URL)
        )
        client = RagClient(base_url, args.timeout)
        if args.command == "ask":
            query = (
                read_query_file(args.query_file)
                if args.query_file is not None
                else args.query
            )
            result = client.ask(query, args.session_id)
        elif args.command == "source":
            result = client.source(args.row_id)
        else:
            result = client.check()
        exit_code = 0
    except SkillError as error:
        result, exit_code = error.result, error.exit_code
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    return exit_code


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())

#!/usr/bin/env python3
"""Submit exactly one request to the independently managed local service.

Standard-library only. Accept field arguments, JSON arguments, or stdin JSON.
The service is already running; submit once without startup or health probing.
"""
from __future__ import annotations

import argparse
import errno
import http.client
import json
import sys
import urllib.error
import urllib.request

BASE_URL = "http://127.0.0.1:27084"
MAX_INPUT_BYTES = 1024 * 1024
SCENARIOS = {
    "finance": "/finance-agent/run",
    "finance_single": "/finance-agent/single/run",
    "travel": "/finance-agent/travel/run",
    "travel_single": "/finance-agent/travel/single/run",
    "lastpay": "/finance-agent/lastpay/run",
    "budget": "/api/v1/projects/collect",
}


class SkillError(Exception):
    def __init__(self, code, message, **details):
        super().__init__(message)
        self.result = {"success": False, "status": code, "message": message, **details}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def http_open(request, timeout):
    # Loopback traffic must not go through a corporate proxy or follow redirects.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    return opener.open(request, timeout=timeout)


def validate_payload(raw):
    if not isinstance(raw, dict):
        raise SkillError("invalid_input", "输入必须是 JSON 对象")
    scenario = raw.get("scenario")
    if not isinstance(scenario, str) or scenario not in SCENARIOS:
        raise SkillError("invalid_input", "scenario 无效", supported_scenarios=list(SCENARIOS))
    allowed = {"scenario", "account", "password"}
    if scenario != "budget":
        allowed.add("unit_name")
    if scenario.endswith("_single"):
        allowed.update(("cert_no", "certNo"))
    if set(raw) - allowed:
        raise SkillError("invalid_input", "存在当前场景不支持的字段；批量入口不接收单号，预算处只接收账号和密码")
    result = {}
    for name in ("account", "password"):
        if not isinstance(raw.get(name), str) or not raw[name].strip():
            raise SkillError("invalid_input", name + " 必须是非空字符串")
        result[name] = raw[name] if name == "password" else raw[name].strip()
    if "unit_name" in raw:
        value = raw["unit_name"]
        if value is not None and not isinstance(value, str):
            raise SkillError("invalid_input", "unit_name 必须是字符串或 null")
        result["unit_name"] = value.strip() if value else None
    if scenario.endswith("_single"):
        if "cert_no" in raw and "certNo" in raw:
            raise SkillError("invalid_input", "cert_no 和 certNo 只能传一个")
        number = raw.get("cert_no", raw.get("certNo"))
        if not isinstance(number, str) or not number.strip():
            raise SkillError("invalid_input", "按单号入口必须提供一个非空字符串 cert_no")
        result["cert_no"] = number.strip()
    if scenario == "budget" and len(result["account"]) > 128:
        raise SkillError("invalid_input", "预算处账号最长为 128 个字符")
    return SCENARIOS[scenario], result


def submit_once(endpoint, payload):
    request = urllib.request.Request(
        BASE_URL + endpoint, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "application/json"}, method="POST",
    )
    try:
        with http_open(request, timeout=20) as response:
            status = response.status
            data = response.read(1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        data = b""
        try:
            # Only busy responses have useful public details. An error body
            # may be truncated or contain echoed credentials; it must never
            # turn an uncertain submission into a retryable local error.
            if status == 409:
                data = exc.read(1024 * 1024)
        except (TimeoutError, OSError, http.client.HTTPException):
            pass
        finally:
            exc.close()
        if status == 409:
            try:
                detail = json.loads(data.decode("utf-8"))
            except (ValueError, UnicodeError):
                detail = {}
            extra = {}
            if isinstance(detail, dict):
                for key in ("active_request_id", "active_scenario"):
                    if isinstance(detail.get(key), str):
                        extra[key] = detail[key]
            raise SkillError("busy", "该账号已有未完成任务；本次未重复提交", http_status=status, **extra)
        if status == 422:
            # FastAPI validation errors may contain password input; don't echo them.
            raise SkillError("invalid_input", "服务拒绝了请求参数；未受理任务", http_status=status)
        if status == 503:
            raise SkillError("service_not_ready", "服务正在关闭或尚未就绪；未受理任务", http_status=status)
        raise SkillError("submission_unconfirmed", "未收到有效受理响应；不要自动重试，以免重复触发", http_status=status)
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, ConnectionRefusedError) or getattr(reason, "errno", None) in (errno.ECONNREFUSED, 10061):
            raise SkillError("service_unavailable", "无法连接本地取数服务；本次未提交业务任务") from None
        raise SkillError("submission_unconfirmed", "提交连接异常，无法确认是否已受理；不要自动重试") from None
    except (TimeoutError, OSError, http.client.HTTPException):
        raise SkillError("submission_unconfirmed", "提交连接异常，无法确认是否已受理；不要自动重试") from None
    try:
        result = json.loads(data.decode("utf-8"))
    except (ValueError, UnicodeError):
        result = None
    if (status not in (200, 202) or len(data) > 1024 * 1024 or not isinstance(result, dict)
            or result.get("success") is not True
            or not isinstance(result.get("request_id"), str) or not result["request_id"].strip()):
        raise SkillError("submission_unconfirmed", "响应不符合受理协议；不要自动重试")
    return result


class InputParser(argparse.ArgumentParser):
    def error(self, message):
        # argparse's default error echoes argv, which can contain credentials.
        raise SkillError("invalid_input", "命令行参数无效；使用 --scenario/--account/--password 等字段参数，或 --json 加一个完整 JSON 参数。可运行 --help 查看用法")


def decode_json(value):
    if isinstance(value, bytes):
        if len(value) > MAX_INPUT_BYTES:
            raise SkillError("invalid_input", "输入不能超过 1 MiB")
        try:
            value = value.decode("utf-8-sig")
        except UnicodeError:
            raise SkillError("invalid_input", "输入必须是 UTF-8 JSON") from None
    try:
        if len(value.encode("utf-8")) > MAX_INPUT_BYTES:
            raise SkillError("invalid_input", "输入不能超过 1 MiB")
        return json.loads(value.lstrip("\ufeff"))
    except (ValueError, UnicodeError):
        raise SkillError("invalid_input", "JSON 格式无效；命令行 JSON 必须作为一个完整参数传入，不要拆分其内部字段") from None


def parse_input(argv=None):
    parser = InputParser(description=__doc__)
    parser.add_argument("payload", nargs="?", help="一个完整 JSON 对象参数；也可使用 --json")
    parser.add_argument("--json", dest="json_payload", help="一个完整 JSON 对象参数")
    parser.add_argument("--scenario", help="finance/finance_single/travel/travel_single/lastpay/budget")
    parser.add_argument("--account", help="账号")
    parser.add_argument("--password", help="密码，按原值传送")
    parser.add_argument("--unit-name", "--unit_name", dest="unit_name", help="可选单位名称")
    parser.add_argument("--cert-no", "--cert_no", "--certNo", dest="cert_no", help="按单号模式的单据编号")
    args = parser.parse_args(argv)
    fields = {key: getattr(args, key) for key in ("scenario", "account", "password", "unit_name", "cert_no")
              if getattr(args, key) is not None}
    source_count = sum((args.payload is not None, args.json_payload is not None, bool(fields)))
    if source_count > 1:
        raise SkillError("invalid_input", "字段参数、--json 和位置 JSON 只能选择一种，不要混用")
    if fields:
        return fields
    if args.json_payload is not None:
        return decode_json(args.json_payload)
    if args.payload is not None:
        return decode_json(args.payload)
    if sys.stdin.isatty():
        raise SkillError("invalid_input", "请通过命令行参数或标准输入提供业务参数")
    stream = getattr(sys.stdin, "buffer", sys.stdin)
    raw = stream.read(MAX_INPUT_BYTES + 1)
    if not raw:
        raise SkillError("invalid_input", "没有收到业务参数；请使用字段参数、--json 或标准输入 JSON")
    return decode_json(raw)


def run(payload):
    """Python entry point: take a dict and return one result dict; never retry."""
    try:
        endpoint, body = validate_payload(payload)
        return submit_once(endpoint, body)
    except SkillError as exc:
        return exc.result
    except (OSError, RuntimeError) as exc:
        return {"success": False, "status": "local_error", "message": "本地调用失败",
                "error_type": type(exc).__name__}


def main(argv=None):
    try:
        result = run(parse_input(argv))
    except SkillError as exc:
        result = exc.result
    except (OSError, RuntimeError) as exc:
        result = {"success": False, "status": "local_error", "message": "读取输入或本地调用失败",
                  "error_type": type(exc).__name__}
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("success") is True else 1


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())

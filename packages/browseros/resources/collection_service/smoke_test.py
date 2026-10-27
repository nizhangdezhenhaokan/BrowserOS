"""Start the actual collection launcher with a selected bundled interpreter.

Only /health and /shutdown are called. --offline supplies an isolated local
configuration endpoint; without it the service uses its deployed configuration.
"""

import argparse
import ctypes
import hashlib
import json
import os
import re
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 27084
QUEUES = ("财务报账审核", "最晚付款日审核", "预算处项目评审", "商旅报销审核")


def listener_pid() -> int:
    """Return the loopback listener PID without inspecting another process."""
    size = ctypes.c_ulong()
    api = ctypes.windll.iphlpapi.GetExtendedTcpTable
    if api(None, ctypes.byref(size), False, socket.AF_INET, 3, 0) != 122:
        raise RuntimeError("Cannot inspect the collection service listener")
    buffer = ctypes.create_string_buffer(size.value)
    if api(buffer, ctypes.byref(size), False, socket.AF_INET, 3, 0):
        raise RuntimeError("Cannot inspect the collection service listener")
    owners = set()
    count = struct.unpack_from("<I", buffer)[0]
    for index in range(count):
        _, address, port, _, _, pid = struct.unpack_from("<6I", buffer, 4 + index * 24)
        if socket.ntohs(port & 0xFFFF) == PORT and address in (0, 0x0100007F):
            owners.add(pid)
    if len(owners) > 1:
        raise RuntimeError("Ambiguous collection service port ownership")
    return next(iter(owners), 0)


def request(path: str, method: str = "GET") -> dict:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    message = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", method=method)
    with opener.open(message, timeout=2) as response:
        return json.loads(response.read(64 * 1024 + 1))


def matches_identity(health: dict) -> bool:
    return (
        health.get("service") == "unified-data-service"
        and health.get("protocol_version") == "1"
        and health.get("port") == PORT
    )


@contextmanager
def configuration(offline: bool):
    if not offline:
        yield {}
        return
    # No credentials, remote logging, database calls or business requests.
    ini = "[remote_logging]\nenabled=false\n[audit_database]\nenabled=false\n"
    dotenv = "POSTGRES_LOOKUP_ENABLED=false\n"
    content = json.dumps(
        {
            "code": 200,
            "data": {
                "config_ini": ini,
                "env_file": dotenv,
                "version": hashlib.sha256((ini + "\0" + dotenv).encode()).hexdigest(),
            },
        }
    ).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            self.send_response(200)
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield {
            "UNIFIED_CONFIG_SERVICE_URL": f"http://127.0.0.1:{server.server_port}/config",
            "UNIFIED_CONFIG_SERVICE_TIMEOUT_SECONDS": "2",
            "UNIFIED_CONFIG_SERVICE_MAX_ATTEMPTS": "1",
        }
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def run(
    python: Path,
    service: Path,
    browser: Path,
    state: Path,
    *,
    offline=False,
    timeout=120,
):
    if os.name != "nt":
        raise RuntimeError("This smoke test requires Windows")
    if offline and (service / "config.ini").exists() and (service / ".env").exists():
        raise RuntimeError(
            "Offline smoke requires service files without deployed configuration"
        )
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        probe.bind(("127.0.0.1", PORT))
    logs = state / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    bootstrap = logs / "smoke-bootstrap.log"
    environment = os.environ.copy()
    for name in ("PYTHONHOME", "PYTHONPATH", "PYTHONUSERBASE"):
        environment.pop(name, None)
    environment.update(
        {
            "BROWSEROS_COLLECTION_STATE_DIR": str(state),
            "BROWSEROS_COLLECTION_LOG_DIR": str(logs),
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONUTF8": "1",
            "PYTHONIOENCODING": "utf-8",
        }
    )
    health = None
    with configuration(offline) as overrides, bootstrap.open("wb") as output:
        environment.update(overrides)
        child = subprocess.Popen(
            [
                str(python),
                "-u",
                str(service / "launcher.py"),
                "--browser-executable-path",
                str(browser),
            ],
            cwd=state,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    raise RuntimeError(f"Collection service exited: {child.returncode}")
                owner = listener_pid()
                if owner and owner != child.pid:
                    raise RuntimeError(
                        "Collection service port belongs to another process"
                    )
                if owner == child.pid:
                    try:
                        current = request("/health")
                    except (OSError, urllib.error.URLError, ValueError):
                        current = None
                    if current is not None:
                        if not matches_identity(current):
                            raise RuntimeError(
                                "Collection service health identity does not match"
                            )
                        health = current
                        queues = current.get("queues", {})
                        if current.get("status") == "ok" and all(
                            queues.get(name, {}).get("accepting_requests") is True
                            for name in QUEUES
                        ):
                            break
                time.sleep(0.1)
            else:
                raise RuntimeError(
                    "Collection service did not become ready before timeout"
                )
        finally:
            if child.poll() is None:
                try:
                    if health is not None and listener_pid() == child.pid:
                        request("/shutdown?force=true", "POST")
                        child.wait(timeout=10)
                finally:
                    if child.poll() is None:
                        child.terminate()
                        child.wait(timeout=5)
    if child.returncode != 0:
        raise RuntimeError(f"Collection service shutdown exit code: {child.returncode}")
    return {
        "python": str(python),
        "service": str(service),
        "pid": child.pid,
        "configuration": "offline" if offline else "deployed",
        "queues": {
            name: health["queues"][name]["accepting_requests"] for name in QUEUES
        },
        "exit_code": child.returncode,
        "log_directory": str(logs),
        "smoke": "passed",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", type=Path, required=True)
    parser.add_argument("--service", type=Path, required=True)
    parser.add_argument("--browser", type=Path, required=True)
    parser.add_argument("--state-dir", type=Path, required=True)
    parser.add_argument("--timeout", type=float, default=120)
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    try:
        result = run(
            args.python.resolve(),
            args.service.resolve(),
            args.browser.resolve(),
            args.state_dir.resolve(),
            offline=args.offline,
            timeout=args.timeout,
        )
    except Exception as error:
        # Display only import failures from logs; configuration contents may be private.
        for file in (args.state_dir / "logs").glob("*.log"):
            text = file.read_text(encoding="utf-8", errors="replace")
            for failure in re.findall(
                r"(?:ModuleNotFoundError|ImportError):[^\r\n]+", text
            ):
                print(failure)
        parser.exit(1, f"{error}\nLogs: {args.state_dir / 'logs'}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    main()

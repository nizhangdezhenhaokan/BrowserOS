"""Trusted entry point for sandboxed skill scripts (stdlib only).

The inherited pipes are a per-execution capability. Native code, outside the
sandbox, enforces the destination, method/path allowlist, limits, and deadline.
This urllib adapter provides compatibility; it is not the security boundary.
"""

import base64
import errno
import http.client
import io
import json
import math
import os
import runpy
import struct
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import urllib.response

_MAX_BODY = 1024 * 1024
_MAX_FRAME = 3 * 1024 * 1024


class _MemorySocket:
    def __init__(self, data):
        self.data = data

    def makefile(self, *_args, **_kwargs):
        return io.BytesIO(self.data)


def _read_exact(stream, size):
    parts = bytearray()
    while len(parts) < size:
        data = stream.read(size - len(parts))
        if not data:
            raise OSError("Collection service channel closed")
        parts.extend(data)
    return bytes(parts)


class _Channel:
    def __init__(self, write_handle, read_handle):
        import msvcrt

        # Do not pass the capability to subprocesses spawned by a skill.
        os.set_handle_inheritable(write_handle, False)
        os.set_handle_inheritable(read_handle, False)
        self.writer = os.fdopen(
            msvcrt.open_osfhandle(write_handle, os.O_WRONLY | os.O_BINARY), "wb", 0
        )
        self.reader = os.fdopen(
            msvcrt.open_osfhandle(read_handle, os.O_RDONLY | os.O_BINARY), "rb", 0
        )
        self.lock = threading.Lock()

    def exchange(self, request):
        encoded = json.dumps(request, separators=(",", ":")).encode("utf-8")
        if len(encoded) > 2 * 1024 * 1024:
            raise OSError("Collection service request too large")
        with self.lock:
            packet = memoryview(struct.pack("<I", len(encoded)) + encoded)
            while packet:
                count = self.writer.write(packet)
                if not count:
                    raise OSError("Collection service channel closed")
                packet = packet[count:]
            size = struct.unpack("<I", _read_exact(self.reader, 4))[0]
            if size > _MAX_FRAME:
                raise OSError("Collection service response too large")
            result = json.loads(_read_exact(self.reader, size))
        error = result.get("error")
        if error == "connection_refused":
            raise ConnectionRefusedError(
                errno.ECONNREFUSED, "Collection service unavailable"
            )
        if error == "timeout":
            raise TimeoutError("Collection service request timed out")
        if error:
            raise OSError("Collection service channel: " + error)
        return base64.b64decode(result["response"], validate=True)


def _install(channel):
    original = urllib.request.HTTPHandler.http_open

    def http_open(handler, request):
        parsed = urllib.parse.urlsplit(request.full_url)
        if parsed.scheme != "http" or parsed.netloc != "127.0.0.1:27084":
            return original(handler, request)
        try:
            if parsed.query or parsed.fragment:
                raise OSError("Collection service channel: request_denied")
            body = request.data or b""
            if not isinstance(body, bytes) or len(body) > _MAX_BODY:
                raise OSError("Collection service channel: invalid body")
            timeout = request.timeout
            if not isinstance(timeout, (int, float)) or not math.isfinite(timeout):
                timeout = 20
            timeout_ms = max(1, min(20000, int(timeout * 1000)))
            raw = channel.exchange(
                {
                    "method": request.get_method(),
                    "path": parsed.path or "/",
                    "body": base64.b64encode(body).decode("ascii"),
                    "timeout_ms": timeout_ms,
                }
            )
            response = http.client.HTTPResponse(_MemorySocket(raw))
            response.begin()
            data = response.read()
            response.close()
            result = urllib.response.addinfourl(
                io.BytesIO(data), response.headers, request.full_url, response.status
            )
            result.msg = response.reason
        except OSError as exc:
            raise urllib.error.URLError(exc) from None
        # Even a default urllib opener must never follow a brokered redirect.
        if 300 <= response.status < 400:
            raise urllib.error.HTTPError(
                request.full_url,
                response.status,
                response.reason,
                response.headers,
                result,
            )
        return result

    urllib.request.HTTPHandler.http_open = http_open


def main():
    write_handle, read_handle = map(int, sys.argv[1:3])
    _install(_Channel(write_handle, read_handle))
    sys.argv = sys.argv[3:]
    # Keep -I/-B, the embedded runtime's sys.path, argv, __file__, and the
    # caller's working directory. Skill code remains inside the same LPAC.
    runpy.run_path(sys.argv[0], run_name="__main__")


if __name__ == "__main__":
    main()

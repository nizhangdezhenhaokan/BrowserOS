diff --git a/chrome/browser/browseros/python/python_collection_broker_win.cc b/chrome/browser/browseros/python/python_collection_broker_win.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_collection_broker_win.cc
@@ -0,0 +1,331 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/python/python_collection_broker_win.h"
+
+#include <winsock2.h>
+
+#include <algorithm>
+#include <array>
+#include <cstdint>
+#include <optional>
+#include <string>
+#include <string_view>
+#include <utility>
+
+#include "base/base64.h"
+#include "base/json/json_reader.h"
+#include "base/json/json_writer.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/time/time.h"
+#include "base/values.h"
+#include "base/win/scoped_handle.h"
+
+namespace browseros {
+namespace {
+
+constexpr size_t kMaxBody = 1024 * 1024;
+constexpr size_t kMaxFrame = 2 * 1024 * 1024;
+constexpr size_t kMaxResponse = 2 * 1024 * 1024;
+
+bool Allowed(std::string_view method, std::string_view path) {
+  if (method == "GET") {
+    return path == "/health";
+  }
+  if (method != "POST") {
+    return false;
+  }
+  constexpr std::string_view paths[] = {
+      "/finance-agent/run",         "/finance-agent/single/run",
+      "/finance-agent/travel/run",  "/finance-agent/travel/single/run",
+      "/finance-agent/lastpay/run", "/api/v1/projects/collect"};
+  return std::ranges::contains(paths, path);
+}
+
+// Parent ends are never inheritable; child ends are passed in the explicit
+// handle list. No listening proxy, named endpoint, or machine-wide exemption.
+bool MakePipe(base::win::ScopedHandle& parent,
+              base::win::ScopedHandle& child,
+              bool parent_reads) {
+  SECURITY_ATTRIBUTES attributes = {sizeof(attributes), nullptr, TRUE};
+  HANDLE read = nullptr;
+  HANDLE write = nullptr;
+  if (!::CreatePipe(&read, &write, &attributes, 64 * 1024)) {
+    return false;
+  }
+  parent.Set(parent_reads ? read : write);
+  child.Set(parent_reads ? write : read);
+  if (!::SetHandleInformation(parent.get(), HANDLE_FLAG_INHERIT, 0)) {
+    return false;
+  }
+  if (!parent_reads) {
+    // In particular a malicious child that stops reading cannot block the
+    // worker. Byte-mode writes may be partial; Poll() resumes them later.
+    DWORD mode = PIPE_NOWAIT;
+    return ::SetNamedPipeHandleState(parent.get(), &mode, nullptr, nullptr);
+  }
+  return true;
+}
+
+}  // namespace
+
+struct PythonCollectionBroker::Impl {
+  ~Impl() {
+    CloseSocket();
+    if (winsock) {
+      ::WSACleanup();
+    }
+  }
+
+  void CloseSocket() {
+    if (socket != INVALID_SOCKET) {
+      ::closesocket(socket);
+      socket = INVALID_SOCKET;
+    }
+  }
+
+  void Disable() {
+    CloseSocket();
+    request_read.Close();
+    response_write.Close();
+  }
+
+  void Reply(std::string_view error = {}) {
+    CloseSocket();
+    base::DictValue value;
+    if (!error.empty()) {
+      value.Set("error", error);
+    } else {
+      value.Set("response", base::Base64Encode(response));
+    }
+    auto json = base::WriteJson(value);
+    uint32_t size = static_cast<uint32_t>(json->size());
+    output.clear();
+    for (int shift = 0; shift < 32; shift += 8) {
+      output.push_back(static_cast<char>((size >> shift) & 0xff));
+    }
+    output += *json;
+    written = 0;
+    response.clear();
+    request.clear();
+  }
+
+  void Begin(std::string_view json) {
+    auto value = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
+    const auto* method = value ? value->FindString("method") : nullptr;
+    const auto* path = value ? value->FindString("path") : nullptr;
+    const auto* encoded = value ? value->FindString("body") : nullptr;
+    const auto timeout = value ? value->FindInt("timeout_ms") : std::nullopt;
+    std::string body;
+    if (!method || !path || !encoded || !timeout || *timeout < 1 ||
+        *timeout > 20000 || !Allowed(*method, *path) ||
+        !base::Base64Decode(*encoded, &body) || body.size() > kMaxBody ||
+        (*method == "GET" && !body.empty())) {
+      Reply("request_denied");
+      return;
+    }
+    // Never forward user supplied Host, authentication, proxy, or connection
+    // headers. Both the destination and the complete path are fixed above.
+    request = *method + " " + *path +
+              " HTTP/1.1\r\nHost: 127.0.0.1:27084\r\n"
+              "Connection: close\r\nContent-Type: application/json\r\n"
+              "Accept: application/json\r\nContent-Length: " +
+              base::NumberToString(body.size()) + "\r\n\r\n" + body;
+    sent = 0;
+    connected = false;
+    deadline = base::TimeTicks::Now() + base::Milliseconds(*timeout);
+    socket = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
+    u_long nonblocking = 1;
+    if (socket == INVALID_SOCKET ||
+        ::ioctlsocket(socket, FIONBIO, &nonblocking) != 0) {
+      Reply("connection_failed");
+      return;
+    }
+    sockaddr_in address = {};
+    address.sin_family = AF_INET;
+    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
+    address.sin_port = htons(27084);
+    if (::connect(socket, reinterpret_cast<const sockaddr*>(&address),
+                  sizeof(address)) == 0) {
+      connected = true;
+    } else if (::WSAGetLastError() != WSAEWOULDBLOCK) {
+      Reply("connection_failed");
+    }
+  }
+
+  void PollSocket() {
+    if (base::TimeTicks::Now() >= deadline) {
+      Reply("timeout");
+      return;
+    }
+    if (!connected) {
+      // select() is used only to poll this one nonblocking loopback socket.
+      fd_set writable = {1, {socket}};
+      fd_set errors = {1, {socket}};
+      timeval instant = {};
+      int ready = ::select(0, nullptr, &writable, &errors, &instant);
+      if (ready == SOCKET_ERROR) {
+        Reply("connection_failed");
+        return;
+      }
+      if (!ready) {
+        return;
+      }
+      int error = 0;
+      int length = sizeof(error);
+      if (::getsockopt(socket, SOL_SOCKET, SO_ERROR,
+                       reinterpret_cast<char*>(&error), &length) != 0 ||
+          error) {
+        Reply(error == WSAECONNREFUSED ? "connection_refused"
+                                       : "connection_failed");
+        return;
+      }
+      connected = true;
+    }
+    if (sent < request.size()) {
+      auto remaining = std::string_view(request).substr(sent);
+      int count = ::send(
+          socket, remaining.data(),
+          static_cast<int>(std::min<size_t>(remaining.size(), 64 * 1024)), 0);
+      if (count == SOCKET_ERROR) {
+        if (::WSAGetLastError() != WSAEWOULDBLOCK) {
+          Reply("connection_failed");
+        }
+        return;
+      }
+      sent += count;
+      if (sent < request.size()) {
+        return;
+      }
+    }
+    // Connection: close bounds framing to EOF; Python's HTTPResponse then
+    // parses status/headers, Content-Length, and chunked bodies as usual.
+    for (int i = 0; i < 4; ++i) {
+      std::array<char, 16384> buffer;
+      int count = ::recv(socket, buffer.data(), buffer.size(), 0);
+      if (count == 0) {
+        Reply();
+        return;
+      }
+      if (count == SOCKET_ERROR) {
+        if (::WSAGetLastError() != WSAEWOULDBLOCK) {
+          Reply("connection_failed");
+        }
+        return;
+      }
+      if (response.size() + count > kMaxResponse) {
+        Reply("response_too_large");
+        return;
+      }
+      response.append(buffer.data(), count);
+    }
+  }
+
+  void Poll() {
+    if (!request_read.is_valid()) {
+      return;
+    }
+    if (!output.empty()) {
+      auto remaining = std::string_view(output).substr(written);
+      DWORD count = 0;
+      if (!::WriteFile(
+              response_write.get(), remaining.data(),
+              static_cast<DWORD>(std::min<size_t>(remaining.size(), 16384)),
+              &count, nullptr)) {
+        if (::GetLastError() != ERROR_NO_DATA) {
+          Disable();
+        }
+        return;
+      }
+      written += count;
+      if (written == output.size()) {
+        output.clear();
+      }
+      return;
+    }
+    if (socket != INVALID_SOCKET) {
+      PollSocket();
+      return;
+    }
+    DWORD available = 0;
+    if (!::PeekNamedPipe(request_read.get(), nullptr, 0, nullptr, &available,
+                         nullptr)) {
+      Disable();
+      return;
+    }
+    if (available) {
+      std::array<char, 16384> buffer;
+      DWORD count = 0;
+      if (!::ReadFile(request_read.get(), buffer.data(),
+                      std::min<DWORD>(available, buffer.size()), &count,
+                      nullptr)) {
+        Disable();
+        return;
+      }
+      input.append(buffer.data(), count);
+    }
+    if (input.size() < 4) {
+      return;
+    }
+    uint32_t size = 0;
+    for (int i = 0; i < 4; ++i) {
+      size |= static_cast<uint32_t>(static_cast<uint8_t>(input.at(i)))
+              << (i * 8);
+    }
+    if (size > kMaxFrame || input.size() > size + 4) {
+      Disable();
+    } else if (input.size() == size + 4) {
+      Begin(std::string_view(input).substr(4));
+      input.clear();
+    }
+  }
+
+  base::win::ScopedHandle request_read;
+  base::win::ScopedHandle child_write;
+  base::win::ScopedHandle response_write;
+  base::win::ScopedHandle child_read;
+  bool winsock = false;
+  SOCKET socket = INVALID_SOCKET;
+  bool connected = false;
+  base::TimeTicks deadline;
+  std::string input;
+  std::string request;
+  size_t sent = 0;
+  std::string response;
+  std::string output;
+  size_t written = 0;
+};
+
+PythonCollectionBroker::PythonCollectionBroker()
+    : impl_(std::make_unique<Impl>()) {}
+PythonCollectionBroker::~PythonCollectionBroker() = default;
+
+bool PythonCollectionBroker::Initialize() {
+  WSADATA data;
+  impl_->winsock = ::WSAStartup(MAKEWORD(2, 2), &data) == 0;
+  return impl_->winsock &&
+         MakePipe(impl_->request_read, impl_->child_write, true) &&
+         MakePipe(impl_->response_write, impl_->child_read, false);
+}
+
+void PythonCollectionBroker::ConfigureLaunch(base::CommandLine& command,
+                                             base::LaunchOptions& options) {
+  command.AppendArg(base::NumberToString(
+      reinterpret_cast<uintptr_t>(impl_->child_write.get())));
+  command.AppendArg(base::NumberToString(
+      reinterpret_cast<uintptr_t>(impl_->child_read.get())));
+  options.handles_to_inherit.push_back(impl_->child_write.get());
+  options.handles_to_inherit.push_back(impl_->child_read.get());
+}
+
+void PythonCollectionBroker::OnLaunched() {
+  impl_->child_write.Close();
+  impl_->child_read.Close();
+}
+
+void PythonCollectionBroker::Poll() {
+  impl_->Poll();
+}
+
+}  // namespace browseros

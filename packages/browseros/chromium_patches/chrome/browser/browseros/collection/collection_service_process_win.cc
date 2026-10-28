diff --git a/chrome/browser/browseros/collection/collection_service_process_win.cc b/chrome/browser/browseros/collection/collection_service_process_win.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/collection/collection_service_process_win.cc
@@ -0,0 +1,428 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/collection/collection_service_process.h"
+
+#include <windows.h>
+#include <winsock2.h>
+
+#include <iphlpapi.h>
+#include <winhttp.h>
+
+#include <array>
+#include <memory>
+#include <optional>
+#include <utility>
+#include <vector>
+
+#include "base/command_line.h"
+#include "base/compiler_specific.h"
+#include "base/files/file_util.h"
+#include "base/json/json_reader.h"
+#include "base/logging.h"
+#include "base/process/environment_internal.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/win/scoped_process_information.h"
+#include "base/win/startup_information.h"
+#include "net/base/winsock_init.h"
+
+namespace browseros {
+namespace {
+
+constexpr base::TimeDelta kStartupTimeout = base::Minutes(2);
+constexpr base::TimeDelta kHealthCheckInterval = base::Minutes(10);
+constexpr base::TimeDelta kUnhealthyTimeout = base::Seconds(30);
+constexpr size_t kMaxHealthBytes = 64 * 1024;
+
+struct InternetCloser {
+  void operator()(void* handle) const { ::WinHttpCloseHandle(handle); }
+};
+using InternetHandle = std::unique_ptr<void, InternetCloser>;
+
+// Direct loopback only: no proxy, redirects, cookies, credentials or task APIs.
+std::optional<std::string> Request(const wchar_t* method,
+                                   const wchar_t* path,
+                                   DWORD expected_status = 200) {
+  InternetHandle session(::WinHttpOpen(
+      L"GensideAI Collection Manager/1", WINHTTP_ACCESS_TYPE_NO_PROXY,
+      WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
+  if (!session ||
+      !::WinHttpSetTimeouts(session.get(), 1000, 1000, 1000, 1000)) {
+    return std::nullopt;
+  }
+  InternetHandle connection(
+      ::WinHttpConnect(session.get(), L"127.0.0.1", kCollectionServicePort, 0));
+  if (!connection) {
+    return std::nullopt;
+  }
+  InternetHandle request(::WinHttpOpenRequest(connection.get(), method, path,
+                                              nullptr, WINHTTP_NO_REFERER,
+                                              WINHTTP_DEFAULT_ACCEPT_TYPES, 0));
+  DWORD disabled = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES;
+  DWORD autologon = WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH;
+  if (!request ||
+      !::WinHttpSetOption(request.get(), WINHTTP_OPTION_DISABLE_FEATURE,
+                          &disabled, sizeof(disabled)) ||
+      !::WinHttpSetOption(request.get(), WINHTTP_OPTION_AUTOLOGON_POLICY,
+                          &autologon, sizeof(autologon)) ||
+      !::WinHttpSendRequest(request.get(), WINHTTP_NO_ADDITIONAL_HEADERS, 0,
+                            WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
+      !::WinHttpReceiveResponse(request.get(), nullptr)) {
+    return std::nullopt;
+  }
+  DWORD status = 0;
+  DWORD size = sizeof(status);
+  if (!::WinHttpQueryHeaders(
+          request.get(), WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
+          WINHTTP_HEADER_NAME_BY_INDEX, &status, &size,
+          WINHTTP_NO_HEADER_INDEX) ||
+      status != expected_status) {
+    return std::nullopt;
+  }
+  std::string body;
+  std::array<char, 4096> buffer;
+  const auto deadline = base::TimeTicks::Now() + base::Seconds(3);
+  for (;;) {
+    DWORD read = 0;
+    if (base::TimeTicks::Now() >= deadline ||
+        !::WinHttpReadData(request.get(), buffer.data(), buffer.size(),
+                           &read) ||
+        body.size() + read > kMaxHealthBytes) {
+      return std::nullopt;
+    }
+    if (!read) {
+      return body;
+    }
+    body.append(buffer.data(), read);
+  }
+}
+
+// -1: inspection failed, 0: no listener, >0: one owning PID. Reject ambiguous
+// listeners too, rather than trusting an unrelated HTTP response.
+int64_t ListenerPid() {
+  DWORD size = 0;
+  if (::GetExtendedTcpTable(nullptr, &size, FALSE, AF_INET,
+                            TCP_TABLE_OWNER_PID_LISTENER,
+                            0) != ERROR_INSUFFICIENT_BUFFER) {
+    return -1;
+  }
+  std::vector<unsigned char> buffer(size);
+  // SAFETY: GetExtendedTcpTable supplies the required byte count; storage stays
+  // alive through the API call and the table traversal below.
+  auto* table =
+      UNSAFE_BUFFERS(reinterpret_cast<MIB_TCPTABLE_OWNER_PID*>(buffer.data()));
+  if (::GetExtendedTcpTable(table, &size, FALSE, AF_INET,
+                            TCP_TABLE_OWNER_PID_LISTENER, 0) != NO_ERROR) {
+    return -1;
+  }
+  int64_t owner = 0;
+  for (DWORD i = 0; i < table->dwNumEntries; ++i) {
+    // Windows API returns a variable-length array in caller-owned storage.
+    const auto& row = UNSAFE_BUFFERS(table->table[i]);
+    if (ntohs(static_cast<u_short>(row.dwLocalPort)) !=
+            kCollectionServicePort ||
+        (row.dwLocalAddr != INADDR_ANY &&
+         row.dwLocalAddr != htonl(INADDR_LOOPBACK))) {
+      continue;
+    }
+    if (owner && owner != row.dwOwningPid) {
+      return -1;
+    }
+    owner = row.dwOwningPid;
+  }
+  return owner;
+}
+
+// Binding exclusively also detects bound-but-not-listening sockets.
+bool PortAvailable() {
+  net::EnsureWinsockInit();
+  SOCKET socket = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
+  if (socket == INVALID_SOCKET) {
+    return false;
+  }
+  BOOL exclusive = TRUE;
+  sockaddr_in address = {};
+  address.sin_family = AF_INET;
+  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
+  address.sin_port = htons(kCollectionServicePort);
+  bool available = ::setsockopt(socket, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
+                                reinterpret_cast<const char*>(&exclusive),
+                                sizeof(exclusive)) == 0 &&
+                   ::bind(socket, reinterpret_cast<const sockaddr*>(&address),
+                          sizeof(address)) == 0;
+  ::closesocket(socket);
+  return available;
+}
+
+}  // namespace
+
+CollectionHealth ParseCollectionHealth(std::string_view json) {
+  CollectionHealth health;
+  auto payload = base::JSONReader::ReadDict(json, base::JSON_PARSE_RFC);
+  if (!payload || payload->FindString("service") == nullptr ||
+      *payload->FindString("service") != "unified-data-service" ||
+      payload->FindString("protocol_version") == nullptr ||
+      *payload->FindString("protocol_version") != "1" ||
+      payload->FindInt("port") != kCollectionServicePort) {
+    return health;
+  }
+  health.identity_matches = true;
+  const auto* queues = payload->FindDict("queues");
+  health.ready =
+      payload->FindString("status") && *payload->FindString("status") == "ok";
+  for (auto name : kCollectionQueueNames) {
+    const auto* queue = queues ? queues->FindDict(name) : nullptr;
+    bool accepting = queue && queue->FindBool("accepting_requests") == true;
+    health.queues.Set(name, accepting);
+    health.ready &= accepting;
+  }
+  return health;
+}
+
+CollectionServiceProcess::CollectionServiceProcess(
+    base::FilePath browser_executable,
+    base::FilePath user_data_dir)
+    : CollectionServiceProcess(
+          browser_executable,
+          user_data_dir,
+          browser_executable.DirName()
+              .AppendASCII("python_runtime")
+              .AppendASCII("python.exe"),
+          browser_executable.DirName().AppendASCII("CollectionService")) {}
+
+CollectionServiceProcess::CollectionServiceProcess(
+    base::FilePath browser_executable,
+    base::FilePath user_data_dir,
+    base::FilePath python_executable,
+    base::FilePath service_dir)
+    : browser_executable_(std::move(browser_executable)),
+      service_dir_(std::move(service_dir)),
+      python_executable_(std::move(python_executable)),
+      state_dir_(user_data_dir.AppendASCII("CollectionService")),
+      log_dir_(state_dir_.AppendASCII("logs")) {}
+
+CollectionServiceProcess::~CollectionServiceProcess() {
+  Stop(true);
+}
+
+base::DictValue CollectionServiceProcess::Snapshot() const {
+  base::DictValue result;
+  result.Set("state", state_);
+  result.Set("error", error_);
+  result.Set("port", kCollectionServicePort);
+  result.Set("restarts", restarts_);
+  result.Set("max_restarts", kCollectionServiceMaxRestarts);
+  result.Set("pid", process_.IsValid() ? static_cast<int>(process_.Pid()) : 0);
+  result.Set("log_directory", log_dir_.AsUTF8Unsafe());
+  result.Set("queues", queues_.Clone());
+  return result;
+}
+
+void CollectionServiceProcess::Fail(std::string message, bool retry) {
+  Stop(false);
+  error_ = std::move(message);
+  queues_.clear();
+  LOG(WARNING) << "collection service: " << error_;
+  if (retry && restarts_ < kCollectionServiceMaxRestarts) {
+    ++restarts_;
+    state_ = "retrying";
+    retry_at_ = base::TimeTicks::Now() + base::Seconds(2 << (restarts_ - 1));
+  } else {
+    terminal_ = true;
+    state_ = "failed";
+  }
+}
+
+void CollectionServiceProcess::Launch() {
+  if (!PortAvailable()) {
+    Fail("127.0.0.1:27084 is occupied or cannot be reserved exclusively",
+         false);
+    state_ = "port_conflict";
+    return;
+  }
+  if (!browser_executable_.IsAbsolute() || !state_dir_.IsAbsolute() ||
+      !base::PathExists(python_executable_) ||
+      !base::PathExists(service_dir_.AppendASCII("launcher.py"))) {
+    Fail(
+        "Bundled python_runtime/python.exe or CollectionService/launcher.py is "
+        "missing",
+        false);
+    return;
+  }
+  if (!base::CreateDirectory(log_dir_) ||
+      !base::CreateDirectory(state_dir_.AppendASCII("data"))) {
+    Fail("Cannot create the collection service's writable data/log directory",
+         false);
+    return;
+  }
+  // The service owns rotating business logs. This separate file captures only
+  // early bootstrap errors; console logging is disabled after initialization.
+  const auto bootstrap = log_dir_.AppendASCII("bootstrap.log");
+  const auto previous = log_dir_.AppendASCII("bootstrap.previous.log");
+  base::DeleteFile(previous);
+  if (base::PathExists(bootstrap) && !base::Move(bootstrap, previous)) {
+    Fail("Cannot rotate collection service bootstrap log", false);
+    return;
+  }
+  SECURITY_ATTRIBUTES attributes = {sizeof(attributes), nullptr, TRUE};
+  base::win::ScopedHandle output(
+      ::CreateFileW(bootstrap.value().c_str(), GENERIC_WRITE,
+                    FILE_SHARE_READ | FILE_SHARE_WRITE, &attributes,
+                    CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
+  base::win::ScopedHandle input(::CreateFileW(
+      L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &attributes,
+      OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
+  job_.Set(::CreateJobObjectW(nullptr, nullptr));
+  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {};
+  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
+  if (!output.is_valid() || !input.is_valid() || !job_.is_valid() ||
+      !::SetInformationJobObject(job_.get(), JobObjectExtendedLimitInformation,
+                                 &limits, sizeof(limits))) {
+    Fail("Cannot prepare collection service process handles/log file", true);
+    return;
+  }
+
+  base::CommandLine command(python_executable_);
+  command.AppendArg("-u");
+  command.AppendArgPath(service_dir_.AppendASCII("launcher.py"));
+  command.AppendArg("--browser-executable-path");
+  command.AppendArgPath(browser_executable_);
+  base::EnvironmentMap environment = {
+      {L"BROWSEROS_COLLECTION_STATE_DIR", state_dir_.value()},
+      {L"BROWSEROS_COLLECTION_LOG_DIR", log_dir_.value()},
+      {L"PYTHONUTF8", L"1"},
+      {L"PYTHONIOENCODING", L"utf-8"},
+      {L"PYTHONDONTWRITEBYTECODE", L"1"}};
+  auto current_environment = base::internal::GetEnvironment();
+  auto child_environment =
+      base::internal::AlterEnvironment(current_environment, environment);
+  base::win::StartupInformation startup;
+  HANDLE handles[] = {input.get(), output.get()};
+  HANDLE job_handle = job_.get();
+  // Atomic job assignment at creation avoids an orphan if the browser exits
+  // between CreateProcess and AssignProcessToJobObject. Never inherit the job.
+  if (!startup.InitializeProcThreadAttributeList(2) ||
+      !startup.UpdateProcThreadAttribute(PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
+                                         handles, sizeof(handles)) ||
+      !startup.UpdateProcThreadAttribute(PROC_THREAD_ATTRIBUTE_JOB_LIST,
+                                         &job_handle, sizeof(job_handle))) {
+    Fail("Cannot prepare collection service process attributes", true);
+    return;
+  }
+  auto* info = startup.startup_info();
+  info->dwFlags |= STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
+  info->wShowWindow = SW_HIDE;
+  info->hStdInput = input.get();
+  info->hStdOutput = output.get();
+  info->hStdError = output.get();
+  PROCESS_INFORMATION raw = {};
+  auto line = command.GetCommandLineString();
+  if (!::CreateProcessW(python_executable_.value().c_str(), line.data(),
+                        nullptr, nullptr, TRUE,
+                        CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT |
+                            EXTENDED_STARTUPINFO_PRESENT,
+                        child_environment.data(), state_dir_.value().c_str(),
+                        info, &raw)) {
+    const DWORD error = ::GetLastError();
+    Fail("CreateProcess failed: " + base::NumberToString(error), true);
+    return;
+  }
+  base::win::ScopedProcessInformation launched(raw);
+  process_ = base::Process(launched.TakeProcessHandle());
+  launched_at_ = base::TimeTicks::Now();
+  last_ready_at_ = base::TimeTicks();
+  unhealthy_since_ = base::TimeTicks();
+  state_ = "starting";
+  queues_.clear();
+}
+
+base::DictValue CollectionServiceProcess::Poll() {
+  if (terminal_) {
+    return Snapshot();
+  }
+  if (!process_.IsValid()) {
+    if (base::TimeTicks::Now() >= retry_at_) {
+      Launch();
+    }
+    return Snapshot();
+  }
+  if (::WaitForSingleObject(process_.Handle(), 0) == WAIT_OBJECT_0) {
+    DWORD exit_code = 0;
+    ::GetExitCodeProcess(process_.Handle(), &exit_code);
+    Fail("Collection service exited: " + base::NumberToString(exit_code), true);
+    return Snapshot();
+  }
+  // Keep checking the owned process handle on every poll, but only contact a
+  // healthy service once every ten minutes. Startup and recovery still poll.
+  if (state_ == "ready" &&
+      base::TimeTicks::Now() - last_ready_at_ < kHealthCheckInterval) {
+    return Snapshot();
+  }
+  const auto owner = ListenerPid();
+  if (owner > 0 && owner != process_.Pid()) {
+    Fail("127.0.0.1:27084 belongs to another process", false);
+    state_ = "port_conflict";
+    return Snapshot();
+  }
+  auto health =
+      owner == process_.Pid() ? Request(L"GET", L"/health") : std::nullopt;
+  if (health) {
+    auto parsed = ParseCollectionHealth(*health);
+    if (!parsed.identity_matches) {
+      Fail("Collection service health identity/protocol does not match", false);
+      return Snapshot();
+    }
+    queues_ = std::move(parsed.queues);
+    // Recheck ownership and liveness after HTTP before declaring readiness.
+    if (parsed.ready && ListenerPid() == process_.Pid() &&
+        ::WaitForSingleObject(process_.Handle(), 0) == WAIT_TIMEOUT) {
+      state_ = "ready";
+      error_.clear();
+      last_ready_at_ = base::TimeTicks::Now();
+      unhealthy_since_ = base::TimeTicks();
+      return Snapshot();
+    }
+  } else {
+    queues_.clear();
+  }
+  state_ = last_ready_at_.is_null() ? "starting" : "unhealthy";
+  // A healthy interval is longer than the recovery timeout. Start that timeout
+  // when an unhealthy response is first observed, not at the last good check.
+  if (state_ == "unhealthy" && unhealthy_since_.is_null()) {
+    unhealthy_since_ = base::TimeTicks::Now();
+  }
+  const auto elapsed =
+      base::TimeTicks::Now() -
+      (last_ready_at_.is_null() ? launched_at_ : unhealthy_since_);
+  if (elapsed >=
+      (last_ready_at_.is_null() ? kStartupTimeout : kUnhealthyTimeout)) {
+    Fail("Collection service health check timed out", true);
+  }
+  return Snapshot();
+}
+
+void CollectionServiceProcess::Stop(bool graceful) {
+  if (process_.IsValid()) {
+    // Never send shutdown to a foreign listener, including a replacement that
+    // took the port after our child exited. Forced shutdown cancels pending
+    // work.
+    if (graceful &&
+        ::WaitForSingleObject(process_.Handle(), 0) == WAIT_TIMEOUT &&
+        ListenerPid() == process_.Pid()) {
+      auto health = Request(L"GET", L"/health");
+      if (health && ParseCollectionHealth(*health).identity_matches &&
+          ListenerPid() == process_.Pid()) {
+        Request(L"POST", L"/shutdown?force=true", 202);
+        ::WaitForSingleObject(process_.Handle(), 2000);
+      }
+    }
+    job_.Close();
+    ::WaitForSingleObject(process_.Handle(), 2000);
+    process_.Close();
+  } else {
+    job_.Close();
+  }
+}
+
+}  // namespace browseros

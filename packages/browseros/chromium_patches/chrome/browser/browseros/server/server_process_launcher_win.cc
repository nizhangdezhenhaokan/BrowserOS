diff --git a/chrome/browser/browseros/server/server_process_launcher_win.cc b/chrome/browser/browseros/server/server_process_launcher_win.cc
new file mode 100644
index 0000000000000000000000000000000000000000..168b6a2f351924c951209b58661de55788b64971
--- /dev/null
+++ b/chrome/browser/browseros/server/server_process_launcher_win.cc
@@ -0,0 +1,338 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/server/server_process_launcher.h"
+
+#include <windows.h>
+
+#include <algorithm>
+#include <string>
+#include <string_view>
+#include <utility>
+
+#include "base/command_line.h"
+#include "base/files/file_path.h"
+#include "base/functional/bind.h"
+#include "base/json/json_reader.h"
+#include "base/json/json_writer.h"
+#include "base/logging.h"
+#include "base/process/launch.h"
+#include "base/task/bind_post_task.h"
+#include "base/task/thread_pool.h"
+#include "base/threading/scoped_blocking_call.h"
+#include "base/threading/scoped_thread_priority.h"
+#include "base/time/time.h"
+#include "base/values.h"
+#include "base/win/scoped_process_information.h"
+#include "base/win/startup_information.h"
+
+namespace browseros {
+namespace {
+
+// 与 Harness protocol/native/host-ipc.ts 同步。
+constexpr int kIpcVersion = 1;
+constexpr size_t kMaxFrameBytes = 64 * 1024;
+constexpr DWORD kPipeBufferBytes = 4096;
+constexpr char kHandshake[] = "native/handshake";
+constexpr char kHealth[] = "health/ping";
+constexpr char kHandshakeId[] = "browser:1";
+constexpr char kHealthId[] = "browser:2";
+
+bool OpenPipe(bool parent_reads,
+              base::win::ScopedHandle& parent,
+              base::win::ScopedHandle& child) {
+  SECURITY_ATTRIBUTES attributes{sizeof(attributes), nullptr, TRUE};
+  HANDLE read = nullptr;
+  HANDLE write = nullptr;
+  if (!::CreatePipe(&read, &write, &attributes, kPipeBufferBytes)) {
+    return false;
+  }
+  parent.Set(parent_reads ? read : write);
+  child.Set(parent_reads ? write : read);
+  return ::SetHandleInformation(parent.get(), HANDLE_FLAG_INHERIT, 0);
+}
+
+bool WriteRequest(HANDLE input,
+                  const char* id,
+                  const char* method,
+                  base::DictValue params) {
+  auto request = base::DictValue()
+                     .Set("jsonrpc", "2.0")
+                     .Set("id", id)
+                     .Set("method", method);
+  if (!params.empty()) {
+    request.Set("params", std::move(params));
+  }
+  auto line = base::WriteJson(request);
+  if (!line || line->size() >= kPipeBufferBytes / 2) {
+    return false;
+  }
+  line->push_back('\n');
+  // 整个探针只写两次短帧，总量小于空管道容量，且只有一个写入者。
+  DWORD written = 0;
+  return ::WriteFile(input, line->data(), static_cast<DWORD>(line->size()),
+                     &written, nullptr) &&
+         written == line->size();
+}
+
+// 只有本泵读取这些句柄，Peek 后至多读取已在管道中的字节。
+std::string_view ReadAvailable(base::win::ScopedHandle& pipe,
+                               char (&buffer)[kPipeBufferBytes]) {
+  DWORD available = 0;
+  if (!pipe.is_valid()) {
+    return {};
+  }
+  if (!::PeekNamedPipe(pipe.get(), nullptr, 0, nullptr, &available, nullptr)) {
+    pipe.Close();
+    return {};
+  }
+  DWORD read = 0;
+  if (available &&
+      !::ReadFile(pipe.get(), buffer, std::min(available, kPipeBufferBytes),
+                  &read, nullptr)) {
+    pipe.Close();
+  }
+  return {buffer, read};
+}
+
+bool StringIs(const base::DictValue& dict,
+              std::string_view key,
+              std::string_view expected) {
+  const auto* value = dict.FindString(key);
+  return value && *value == expected;
+}
+
+std::optional<base::DictValue> ReadResult(std::string_view line,
+                                          const char* id) {
+  auto response = base::JSONReader::ReadDict(line, base::JSON_PARSE_RFC);
+  if (!response || response->size() != 3 ||
+      !StringIs(*response, "jsonrpc", "2.0") ||
+      !StringIs(*response, "id", id)) {
+    return std::nullopt;
+  }
+  if (auto* result = response->FindDict("result")) {
+    return std::move(*result);
+  }
+  return std::nullopt;
+}
+
+std::string ReadHostEpoch(std::string_view line,
+                          const base::Uuid& browser_epoch,
+                          const base::Uuid& launch_id) {
+  auto result = ReadResult(line, kHandshakeId);
+  if (!result || result->size() != 5 ||
+      result->FindInt("ipcVersion") != kIpcVersion ||
+      !StringIs(*result, "browserEpoch", browser_epoch.AsLowercaseString()) ||
+      !StringIs(*result, "launchId", launch_id.AsLowercaseString())) {
+    return {};
+  }
+  const auto* caps = result->FindDict("capabilities");
+  const auto* methods = caps ? caps->FindList("methods") : nullptr;
+  const auto* epoch = result->FindString("hostEpoch");
+  if (!caps || caps->size() != 2 ||
+      caps->FindInt("maxFrameBytes") != static_cast<int>(kMaxFrameBytes) ||
+      !methods || methods->size() != 1 || !(*methods)[0].is_string() ||
+      (*methods)[0].GetString() != kHealth || !epoch ||
+      !base::Uuid::ParseLowercase(*epoch).is_valid()) {
+    return {};
+  }
+  return *epoch;
+}
+
+}  // namespace
+
+base::Process LaunchServerProcess(const base::CommandLine& command_line) {
+  base::win::StartupInformation startup_info;
+  STARTUPINFO* startup_info_ptr = startup_info.startup_info();
+  startup_info_ptr->dwFlags |= STARTF_USESHOWWINDOW;
+  startup_info_ptr->wShowWindow = SW_HIDE;
+
+  PROCESS_INFORMATION raw_process_info = {};
+  std::wstring writable_command_line = command_line.GetCommandLineString();
+  SCOPED_MAY_LOAD_LIBRARY_AT_BACKGROUND_PRIORITY();
+  if (!::CreateProcessW(nullptr, writable_command_line.data(), nullptr, nullptr,
+                        FALSE, CREATE_NO_WINDOW, nullptr, nullptr,
+                        startup_info_ptr, &raw_process_info)) {
+    DPLOG(ERROR) << "browseros: Failed to launch managed server";
+    return base::Process();
+  }
+
+  base::win::ScopedProcessInformation process_info(raw_process_info);
+  return base::Process(process_info.TakeProcessHandle());
+}
+
+NativeHostLaunch LaunchNativeHarnessHost(const base::FilePath& executable,
+                                         const base::FilePath& database,
+                                         const base::Uuid& browser_epoch) {
+  if (!executable.IsAbsolute() || !database.IsAbsolute() ||
+      !browser_epoch.is_valid()) {
+    return {};
+  }
+
+  const auto launch_id = base::Uuid::GenerateRandomV4();
+  base::CommandLine command_line(executable);
+  // Bun 编译入口在 stdio 模式接收位置参数，路径由 CommandLine 引用。
+  command_line.AppendArg("--native-stdio");
+  command_line.AppendArgPath(database);
+  command_line.AppendArg(browser_epoch.AsLowercaseString());
+  command_line.AppendArg(launch_id.AsLowercaseString());
+
+  base::win::ScopedHandle input, output, error;
+  base::win::ScopedHandle child_input, child_output, child_error;
+  if (!OpenPipe(false, input, child_input) ||
+      !OpenPipe(true, output, child_output) ||
+      !OpenPipe(true, error, child_error)) {
+    PLOG(ERROR) << "browseros: Cannot create Harness IPC pipes";
+    return {};
+  }
+
+  base::LaunchOptions options;
+  options.start_hidden = true;
+  options.stdin_handle = child_input.get();
+  options.stdout_handle = child_output.get();
+  options.stderr_handle = child_error.get();
+  options.handles_to_inherit = {options.stdin_handle, options.stdout_handle,
+                                options.stderr_handle};
+  auto process = base::LaunchProcess(command_line, options);
+  if (!process.IsValid()) {
+    return {};
+  }
+  return {std::move(process), base::MakeRefCounted<NativeHostChannel>(
+                                  std::move(input), std::move(output),
+                                  std::move(error), browser_epoch, launch_id)};
+}
+
+NativeHostChannel::NativeHostChannel(base::win::ScopedHandle input,
+                                     base::win::ScopedHandle output,
+                                     base::win::ScopedHandle error,
+                                     const base::Uuid& browser_epoch,
+                                     const base::Uuid& launch_id)
+    : input_(std::move(input)),
+      output_(std::move(output)),
+      error_(std::move(error)),
+      browser_epoch_(browser_epoch),
+      launch_id_(launch_id) {}
+
+NativeHostChannel::~NativeHostChannel() = default;
+
+void NativeHostChannel::Start(base::Process process,
+                              ReadyCallback ready,
+                              base::OnceClosure exited) {
+  base::ThreadPool::PostTask(
+      FROM_HERE,
+      {base::MayBlock(), base::TaskPriority::USER_BLOCKING,
+       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
+      base::BindOnce(&NativeHostChannel::Pump, base::WrapRefCounted(this),
+                     std::move(process),
+                     base::BindPostTaskToCurrentDefault(std::move(ready)),
+                     base::BindPostTaskToCurrentDefault(std::move(exited))));
+}
+
+void NativeHostChannel::CloseInput() {
+  close_input_.Signal();
+}
+
+bool NativeHostChannel::WaitForDrain() {
+  return drained_.TimedWait(base::Seconds(2));
+}
+
+void NativeHostChannel::Pump(base::Process process,
+                             ReadyCallback ready,
+                             base::OnceClosure exited) {
+  base::ScopedBlockingCall blocking(FROM_HERE, base::BlockingType::WILL_BLOCK);
+  std::string host_epoch;
+  std::string frame;
+  uint64_t stderr_bytes = 0;
+  bool protocol_ok = true;
+  bool process_exited = false;
+  const auto deadline = base::TimeTicks::Now() + base::Seconds(10);
+  if (!close_input_.IsSignaled()) {
+    protocol_ok = WriteRequest(
+        input_.get(), kHandshakeId, kHandshake,
+        base::DictValue()
+            .Set("ipcVersion", kIpcVersion)
+            .Set("browserEpoch", browser_epoch_.AsLowercaseString())
+            .Set("launchId", launch_id_.AsLowercaseString()));
+  }
+
+  // 每次分别读 stdout 和 stderr，stderr 即使持续输出也不会饿死握手。
+  for (;;) {
+    const bool closing = close_input_.IsSignaled();
+    if (closing) {
+      input_.Close();
+    }
+    char buffer[kPipeBufferBytes];
+    const auto err = ReadAvailable(error_, buffer);
+    stderr_bytes += err.size();
+    const auto bytes = ReadAvailable(output_, buffer);
+    const size_t newline = bytes.find('\n');
+    if (!bytes.empty() && protocol_ok) {
+      const auto data = bytes.substr(0, newline);
+      protocol_ok = ready && data.size() <= kMaxFrameBytes - frame.size();
+      if (protocol_ok) {
+        frame.append(data);
+      }
+      if (protocol_ok && newline != std::string_view::npos) {
+        // 请求按回执串行发送，额外输出或同一响应之后的字节均为协议错误。
+        protocol_ok = newline + 1 == bytes.size();
+        if (protocol_ok && input_.is_valid() && host_epoch.empty()) {
+          host_epoch = ReadHostEpoch(frame, browser_epoch_, launch_id_);
+          protocol_ok = !host_epoch.empty() &&
+                        WriteRequest(input_.get(), kHealthId, kHealth, {});
+        } else if (protocol_ok && !host_epoch.empty()) {
+          auto ping = ReadResult(frame, kHealthId);
+          protocol_ok = ping && ping->size() == 2 &&
+                        StringIs(*ping, "status", "ok") &&
+                        StringIs(*ping, "hostEpoch", host_epoch);
+          if (protocol_ok) {
+            std::move(ready).Run(host_epoch);
+          }
+        }
+        frame.clear();
+      }
+    }
+    if (!protocol_ok || !output_.is_valid()) {
+      input_.Close();
+      if (!closing && !ready && exited) {
+        std::move(exited).Run();
+      }
+    }
+    if (ready && !closing &&
+        (!protocol_ok || !output_.is_valid() ||
+         base::TimeTicks::Now() >= deadline)) {
+      input_.Close();
+      std::move(ready).Run({});
+    }
+    if (process_exited) {
+      break;
+    }
+    HANDLE handles[] = {process.Handle(), close_input_.handle()};
+    const DWORD count = closing ? 1 : 2;
+    const DWORD interval = bytes.empty() && err.empty() ? 20 : 0;
+    const auto wait = ::WaitForMultipleObjects(count, handles, FALSE, interval);
+    if (wait == WAIT_FAILED) {
+      break;
+    }
+    // 观察原进程的退出信号，再收集两个管道在退出前留下的字节。
+    process_exited = wait == WAIT_OBJECT_0;
+  }
+  if (ready && !close_input_.IsSignaled()) {
+    std::move(ready).Run({});
+  }
+  input_.Close();
+  output_.Close();
+  error_.Close();
+  if (!protocol_ok || !frame.empty()) {
+    LOG(ERROR) << "browseros: Harness Native Host stdout protocol failure";
+  }
+  LOG(INFO) << "browseros: Harness Native Host pipes closed; stderr bytes="
+            << stderr_bytes
+            << " stdout clean=" << (protocol_ok && frame.empty());
+  drained_.Signal();
+  if (exited) {
+    std::move(exited).Run();
+  }
+}
+
+}  // namespace browseros

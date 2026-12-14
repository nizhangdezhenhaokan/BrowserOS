diff --git a/chrome/browser/browseros/server/server_process_launcher_win.cc b/chrome/browser/browseros/server/server_process_launcher_win.cc
new file mode 100644
index 0000000000..8123c20c5b
--- /dev/null
+++ b/chrome/browser/browseros/server/server_process_launcher_win.cc
@@ -0,0 +1,602 @@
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
+#include "base/containers/span.h"
+#include "base/files/file_path.h"
+#include "base/functional/bind.h"
+#include "base/json/json_reader.h"
+#include "base/json/json_writer.h"
+#include "base/logging.h"
+#include "base/process/launch.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/strings/string_util.h"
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
+constexpr char kGatewayCapability[] = "browser-snapshot-v1";
+constexpr char kClientCapability[] = "client-connection/v1";
+constexpr char kClientConnect[] = "native/client.connect";
+constexpr char kWorkspaceCapability[] = "workspace-read-grant/v1";
+constexpr char kWorkspaceGrant[] = "native/workspace.grant";
+constexpr char kWorkspaceRevoke[] = "native/workspace.revoke";
+constexpr size_t kMaxGatewayFrames = 8;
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
+std::optional<std::string> EncodeFrame(base::DictValue message) {
+  auto line = base::WriteJson(message);
+  if (!line || line->size() > kMaxFrameBytes) {
+    return std::nullopt;
+  }
+  line->push_back('\n');
+  return line;
+}
+
+std::optional<std::string> EncodeRequest(const char* id,
+                                         const char* method,
+                                         base::DictValue params) {
+  auto request = base::DictValue()
+                     .Set("jsonrpc", "2.0")
+                     .Set("id", id)
+                     .Set("method", method);
+  if (!params.empty()) {
+    request.Set("params", std::move(params));
+  }
+  return EncodeFrame(std::move(request));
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
+base::DictValue EncodePrincipal(const NativeHostPrincipal& principal) {
+  return base::DictValue()
+      .Set("profileId", principal.profile_id)
+      .Set("subjectId", principal.subject_id);
+}
+
+bool ProfileBindingMatches(
+    const base::DictValue& result,
+    const std::optional<NativeHostPrincipal>& principal) {
+  if (!principal) {
+    return !result.contains("profileBinding");
+  }
+  const auto* actual = result.FindDict("profileBinding");
+  return actual && actual->size() == 2 &&
+         StringIs(*actual, "profileId", principal->profile_id) &&
+         StringIs(*actual, "subjectId", principal->subject_id);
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
+                          const base::Uuid& launch_id,
+                          const std::optional<NativeHostPrincipal>& principal,
+                          bool offer_gateway,
+                          bool offer_client,
+                          bool offer_workspace,
+                          bool& gateway_negotiated,
+                          bool& client_negotiated,
+                          bool& workspace_negotiated) {
+  auto result = ReadResult(line, kHandshakeId);
+  if (!result || result->size() != (principal ? 6u : 5u) ||
+      result->FindInt("ipcVersion") != kIpcVersion ||
+      !StringIs(*result, "browserEpoch", browser_epoch.AsLowercaseString()) ||
+      !StringIs(*result, "launchId", launch_id.AsLowercaseString()) ||
+      !ProfileBindingMatches(*result, principal)) {
+    return {};
+  }
+  const auto* caps = result->FindDict("capabilities");
+  const auto* methods = caps ? caps->FindList("methods") : nullptr;
+  const auto* epoch = result->FindString("hostEpoch");
+  const bool gateway_ack = caps && caps->contains("browserGateway");
+  const bool client_ack = caps && caps->contains("clientConnection");
+  const bool workspace_ack = caps && caps->contains("workspaceGrant");
+  if (!caps || caps->size() != 2u + gateway_ack + client_ack + workspace_ack ||
+      (gateway_ack && (!offer_gateway ||
+                       !StringIs(*caps, "browserGateway", kGatewayCapability))) ||
+      (client_ack && (!offer_client ||
+                      !StringIs(*caps, "clientConnection", kClientCapability))) ||
+      (workspace_ack &&
+       (!offer_workspace ||
+        !StringIs(*caps, "workspaceGrant", kWorkspaceCapability))) ||
+      caps->FindInt("maxFrameBytes") != static_cast<int>(kMaxFrameBytes) ||
+      !methods || methods->size() != 1 || !(*methods)[0].is_string() ||
+      (*methods)[0].GetString() != kHealth || !epoch ||
+      !base::Uuid::ParseLowercase(*epoch).is_valid()) {
+    return {};
+  }
+  gateway_negotiated = gateway_ack;
+  client_negotiated = client_ack;
+  workspace_negotiated = workspace_ack;
+  return *epoch;
+}
+
+}  // namespace
+
+std::optional<std::string> ReadNativeWorkspaceDirectoryIdentity(
+    const base::FilePath& path) {
+  const auto& value = path.value();
+  if (value.size() < 3 || !base::IsAsciiAlpha(value[0]) || value[1] != L':' ||
+      (value[2] != L'\\' && value[2] != L'/')) {
+    return std::nullopt;
+  }
+  const std::wstring drive_root{value[0], L':', L'\\'};
+  const UINT drive_type = ::GetDriveTypeW(drive_root.c_str());
+  if (drive_type != DRIVE_FIXED && drive_type != DRIVE_REMOVABLE) {
+    return std::nullopt;
+  }
+  // 只读取目录元数据，Host 在严格原生打开同一个根时比对这份身份。
+  base::win::ScopedHandle directory(::CreateFileW(
+      path.value().c_str(), FILE_READ_ATTRIBUTES,
+      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
+      OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
+      nullptr));
+  FILE_ATTRIBUTE_TAG_INFO tag{};
+  FILE_ID_INFO info{};
+  static_assert(sizeof(FILE_ID_INFO) == 24);
+  if (!directory.is_valid() ||
+      !::GetFileInformationByHandleEx(directory.get(), FileAttributeTagInfo,
+                                      &tag, sizeof(tag)) ||
+      !(tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) ||
+      (tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
+      !::GetFileInformationByHandleEx(directory.get(), FileIdInfo, &info,
+                                      sizeof(info))) {
+    return std::nullopt;
+  }
+  return base::ToLowerASCII(base::HexEncode(base::byte_span_from_ref(info)));
+}
+
+bool NativeHostPrincipal::IsValid() const {
+  const auto valid = [](const std::string& id) {
+    return !id.empty() && id.size() <= 256 &&
+           id.find('\0') == std::string::npos && base::IsStringUTF8(id);
+  };
+  return valid(profile_id) && valid(subject_id);
+}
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
+NativeHostLaunch LaunchNativeHarnessHost(
+    const base::FilePath& executable,
+    const base::FilePath& database,
+    const base::Uuid& browser_epoch,
+    std::optional<NativeHostPrincipal> principal,
+    std::optional<std::string> client_extension_id) {
+  if (!executable.IsAbsolute() || !database.IsAbsolute() ||
+      !browser_epoch.is_valid() || (principal && !principal->IsValid()) ||
+      (client_extension_id &&
+       (!principal || client_extension_id->size() != 32 ||
+        !base::ContainsOnlyChars(*client_extension_id, "abcdefghijklmnop")))) {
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
+  // 非秘密主体随可信启动描述交给子进程，与握手声明分别核对。
+  if (principal) {
+    command_line.AppendArg(principal->profile_id);
+    command_line.AppendArg(principal->subject_id);
+  }
+  if (client_extension_id) {
+    command_line.AppendArg("--client-extension-id");
+    command_line.AppendArg(*client_extension_id);
+  }
+
+  base::win::ScopedHandle input, output, error;
+  base::win::ScopedHandle child_input, child_output, child_error;
+  if (!OpenPipe(false, input, child_input) ||
+      !OpenPipe(true, output, child_output) ||
+      !OpenPipe(true, error, child_error)) {
+    PLOG(ERROR) << "browseros: Cannot create Harness IPC pipes";
+    return {};
+  }
+  // 只切换父写端。单后台泵分段写，阻塞的子进程读端仍可收到 EOF。
+  DWORD write_mode = PIPE_NOWAIT;
+  if (!::SetNamedPipeHandleState(input.get(), &write_mode, nullptr, nullptr)) {
+    PLOG(ERROR) << "browseros: Cannot set Harness IPC write mode";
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
+                                  std::move(error), browser_epoch, launch_id,
+                                  std::move(principal))};
+}
+
+NativeHostChannel::NativeHostChannel(base::win::ScopedHandle input,
+                                     base::win::ScopedHandle output,
+                                     base::win::ScopedHandle error,
+                                     const base::Uuid& browser_epoch,
+                                     const base::Uuid& launch_id,
+                                     std::optional<NativeHostPrincipal> principal)
+    : input_(std::move(input)),
+      output_(std::move(output)),
+      error_(std::move(error)),
+      browser_epoch_(browser_epoch),
+      launch_id_(launch_id),
+      principal_(std::move(principal)) {}
+
+NativeHostChannel::~NativeHostChannel() = default;
+
+void NativeHostChannel::Start(base::Process process,
+                              ReadyCallback ready,
+                              base::OnceClosure exited,
+                              GatewayCallback gateway,
+                              bool offer_client_connection) {
+  offer_client_connection = offer_client_connection && gateway && principal_;
+  if (gateway) {
+    gateway = base::BindPostTaskToCurrentDefault(std::move(gateway));
+  }
+  base::ThreadPool::PostTask(
+      FROM_HERE,
+      {base::MayBlock(), base::TaskPriority::USER_BLOCKING,
+       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
+      base::BindOnce(&NativeHostChannel::Pump, base::WrapRefCounted(this),
+                     std::move(process),
+                     base::BindPostTaskToCurrentDefault(std::move(ready)),
+                     base::BindPostTaskToCurrentDefault(std::move(exited)),
+                     std::move(gateway), offer_client_connection));
+}
+
+bool NativeHostChannel::SendGatewayFrame(base::DictValue message) {
+  return QueueFrame(std::move(message), gateway_ready_);
+}
+
+bool NativeHostChannel::RequestClientConnection(const std::string& id,
+                                               const std::string& extension_id) {
+  return QueueFrame(base::DictValue()
+                        .Set("jsonrpc", "2.0")
+                        .Set("id", id)
+                        .Set("method", kClientConnect)
+                        .Set("params", base::DictValue().Set("extensionId", extension_id)),
+                    client_connection_ready_);
+}
+
+bool NativeHostChannel::RequestWorkspace(const std::string& id,
+                                         bool revoke,
+                                         base::DictValue params) {
+  // 工作区授予与连接票使用同一个有界写队列，能力单独协商。
+  return QueueFrame(
+      base::DictValue()
+          .Set("jsonrpc", "2.0")
+          .Set("id", id)
+          .Set("method", revoke ? kWorkspaceRevoke : kWorkspaceGrant)
+          .Set("params", std::move(params)),
+      workspace_ready_);
+}
+
+bool NativeHostChannel::QueueFrame(base::DictValue message,
+                                   const std::atomic<bool>& ready) {
+  auto frame = EncodeFrame(std::move(message));
+  base::AutoLock lock(outgoing_lock_);
+  if (!frame || !ready.load() || close_input_.IsSignaled() ||
+      outgoing_.size() >= kMaxGatewayFrames) {
+    return false;
+  }
+  outgoing_.push_back(std::move(*frame));
+  return true;
+}
+
+void NativeHostChannel::CloseInput() {
+  gateway_ready_.store(false);
+  client_connection_ready_.store(false);
+  workspace_ready_.store(false);
+  close_input_.Signal();
+}
+
+bool NativeHostChannel::WaitForDrain() {
+  return drained_.TimedWait(base::Seconds(2));
+}
+
+void NativeHostChannel::Pump(base::Process process,
+                             ReadyCallback ready,
+                             base::OnceClosure exited,
+                             GatewayCallback gateway,
+                             bool offer_client_connection) {
+  base::ScopedBlockingCall blocking(FROM_HERE, base::BlockingType::WILL_BLOCK);
+  std::string host_epoch;
+  bool negotiated = false;
+  bool client_negotiated = false;
+  bool workspace_negotiated = false;
+  const bool offer_workspace = gateway && principal_;
+  std::string frame;
+  uint64_t stderr_bytes = 0;
+  bool protocol_ok = true;
+  bool process_exited = false;
+  const auto startup_deadline = base::TimeTicks::Now() + base::Seconds(10);
+  auto params = base::DictValue()
+                    .Set("ipcVersion", kIpcVersion)
+                    .Set("browserEpoch", browser_epoch_.AsLowercaseString())
+                    .Set("launchId", launch_id_.AsLowercaseString());
+  if (principal_) {
+    params.Set("profileBinding", EncodePrincipal(*principal_));
+  }
+  if (gateway) {
+    params.Set("browserGateway", kGatewayCapability);
+  }
+  if (offer_client_connection) {
+    params.Set("clientConnection", kClientCapability);
+  }
+  if (offer_workspace) {
+    params.Set("workspaceGrant", kWorkspaceCapability);
+  }
+  auto writing = EncodeRequest(kHandshakeId, kHandshake, std::move(params));
+  size_t written = 0;
+  auto write_deadline = base::TimeTicks::Now() + base::Seconds(2);
+
+  const auto receive = [&](std::string_view line, bool closing) -> bool {
+    if (ready) {
+      if (host_epoch.empty()) {
+        host_epoch = ReadHostEpoch(line, browser_epoch_, launch_id_, principal_,
+                                   !!gateway, offer_client_connection,
+                                   offer_workspace, negotiated,
+                                   client_negotiated, workspace_negotiated);
+        if (host_epoch.empty() || writing || closing) {
+          return false;
+        }
+        writing = EncodeRequest(kHealthId, kHealth, {});
+        written = 0;
+        write_deadline = base::TimeTicks::Now() + base::Seconds(2);
+        return writing.has_value();
+      }
+      auto ping = ReadResult(line, kHealthId);
+      if (!ping || ping->size() != 2 || !StringIs(*ping, "status", "ok") ||
+          !StringIs(*ping, "hostEpoch", host_epoch)) {
+        return false;
+      }
+      gateway_ready_.store(negotiated && !closing);
+      client_connection_ready_.store(client_negotiated && !closing);
+      workspace_ready_.store(workspace_negotiated && !closing);
+      std::move(ready).Run(host_epoch);
+      return true;
+    }
+    auto message = base::JSONReader::ReadDict(line, base::JSON_PARSE_RFC);
+    if (!message || !StringIs(*message, "jsonrpc", "2.0")) {
+      return false;
+    }
+    const std::string* id = message->FindString("id");
+    const bool client_reply = client_negotiated && id &&
+                              id->starts_with("browser:client:") &&
+                              !message->contains("method");
+    const bool workspace_reply = workspace_negotiated && id &&
+                                 id->starts_with("browser:workspace:") &&
+                                 !message->contains("method");
+    // 扩展的授予请求只在原 Browser Gateway 连接接收回执。
+    const bool browser_grant_reply = negotiated && id &&
+                                     id->starts_with("browser:grant:") &&
+                                     !message->contains("method");
+    const bool browser_request = negotiated &&
+        (StringIs(*message, "method", "native/browser.snapshot") ||
+         StringIs(*message, "method", "native/browser.cancel"));
+    if (!client_reply && !workspace_reply && !browser_grant_reply &&
+        !browser_request) {
+      return false;
+    }
+    if (closing) {
+      return true;
+    }
+    // UI 积压达到上限就关连接，不保留无界任务。
+    if (gateway_frames_.fetch_add(1) >= static_cast<int>(kMaxGatewayFrames)) {
+      gateway_frames_.fetch_sub(1);
+      return false;
+    }
+    gateway.Run(std::move(*message), base::ScopedClosureRunner(base::BindOnce(
+        [](scoped_refptr<NativeHostChannel> channel) {
+          channel->gateway_frames_.fetch_sub(1);
+        }, base::WrapRefCounted(this))));
+    return true;
+  };
+
+  // 每轮交替处理两条输出与父写入，背压不阻止 stderr 排空或关闭。
+  for (;;) {
+    const bool closing = close_input_.IsSignaled();
+    if (closing) {
+      input_.Close();
+    }
+    char buffer[kPipeBufferBytes];
+    const auto err = ReadAvailable(error_, buffer);
+    stderr_bytes += err.size();
+    auto bytes = ReadAvailable(output_, buffer);
+    const bool idle = bytes.empty() && err.empty();
+    while (protocol_ok && !bytes.empty()) {
+      const auto newline = bytes.find('\n');
+      const auto part = bytes.substr(0, newline);
+      protocol_ok = part.size() <= kMaxFrameBytes - frame.size();
+      if (!protocol_ok) {
+        break;
+      }
+      frame.append(part);
+      if (newline == std::string_view::npos) {
+        break;
+      }
+      protocol_ok = receive(frame, closing || process_exited);
+      frame.clear();
+      bytes.remove_prefix(newline + 1);
+    }
+    if (input_.is_valid() && protocol_ok && !process_exited) {
+      // 仅协商 Client 的 Host 也须排空同一个出站队列。
+      if (!writing &&
+          (GatewayReady() || ClientConnectionReady() || WorkspaceReady())) {
+        base::AutoLock lock(outgoing_lock_);
+        if (!outgoing_.empty()) {
+          writing = std::move(outgoing_.front());
+          outgoing_.pop_front();
+          written = 0;
+          write_deadline = base::TimeTicks::Now() + base::Seconds(2);
+        }
+      }
+      if (writing) {
+        DWORD amount = 0;
+        protocol_ok = base::TimeTicks::Now() < write_deadline &&
+                      ::WriteFile(input_.get(), writing->data() + written,
+                                  static_cast<DWORD>(writing->size() - written),
+                                  &amount, nullptr);
+        written += amount;
+        if (written == writing->size()) {
+          writing.reset();
+        }
+      }
+    }
+    if (!protocol_ok || !output_.is_valid()) {
+      gateway_ready_.store(false);
+      client_connection_ready_.store(false);
+      workspace_ready_.store(false);
+      input_.Close();
+      if (!closing && !ready && exited) {
+        std::move(exited).Run();
+      }
+    }
+    if (ready && !closing &&
+        (!protocol_ok || !output_.is_valid() ||
+         base::TimeTicks::Now() >= startup_deadline)) {
+      input_.Close();
+      std::move(ready).Run({});
+    }
+    if (process_exited) {
+      if (idle) {
+        break;
+      }
+      continue;
+    }
+    HANDLE handles[] = {process.Handle(), close_input_.handle()};
+    const DWORD count = closing ? 1 : 2;
+    const auto wait = ::WaitForMultipleObjects(count, handles, FALSE,
+                                               idle ? 20 : 0);
+    if (wait == WAIT_FAILED) {
+      break;
+    }
+    process_exited = wait == WAIT_OBJECT_0;
+  }
+  if (ready && !close_input_.IsSignaled()) {
+    std::move(ready).Run({});
+  }
+  gateway_ready_.store(false);
+  client_connection_ready_.store(false);
+  workspace_ready_.store(false);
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

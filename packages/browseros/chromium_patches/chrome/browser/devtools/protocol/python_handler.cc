diff --git a/chrome/browser/devtools/protocol/python_handler.cc b/chrome/browser/devtools/protocol/python_handler.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/devtools/protocol/python_handler.cc
@@ -0,0 +1,228 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/devtools/protocol/python_handler.h"
+
+#include <utility>
+
+#include "base/functional/bind.h"
+#include "base/strings/utf_string_conversions.h"
+#include "chrome/browser/browseros/core/temporary_credentials.h"
+
+namespace {
+
+const char* StatusName(browseros::PythonProcessStatus status) {
+  using Status = browseros::PythonProcessStatus;
+  switch (status) {
+    case Status::kExited:
+      return "exited";
+    case Status::kTimedOut:
+      return "timed_out";
+    case Status::kTerminated:
+      return "terminated";
+    case Status::kInvalidOptions:
+      return "invalid_options";
+    case Status::kInterpreterNotFound:
+      return "interpreter_not_found";
+    case Status::kLaunchFailed:
+      return "launch_failed";
+    case Status::kIoError:
+      return "io_error";
+  }
+}
+
+std::string ValidUtf8(const std::string& bytes) {
+  // Scripts may write arbitrary bytes, and output limits may split a code
+  // point.
+  return base::UTF16ToUTF8(base::UTF8ToUTF16(bytes));
+}
+
+}  // namespace
+
+PythonHandler::PythonHandler(protocol::UberDispatcher* dispatcher,
+                             base::FilePath skill_catalog_directory)
+    : skill_catalog_directory_(skill_catalog_directory.empty()
+                                   ? browseros::GetBundledPythonExecutablePath()
+                                         .DirName()
+                                         .DirName()
+                                         .AppendASCII(".skills")
+                                   : std::move(skill_catalog_directory)) {
+  protocol::Python::Dispatcher::wire(dispatcher, this);
+}
+
+PythonHandler::~PythonHandler() = default;
+
+protocol::Response PythonHandler::Start(
+    const std::string& execution_id,
+    const std::string& script_path,
+    const std::string& skill_directory,
+    std::unique_ptr<protocol::Array<std::string>> arguments,
+    std::optional<std::string> working_directory,
+    std::optional<int> timeout_ms,
+    std::optional<int> max_output_bytes,
+    std::optional<std::string> credential_context_id,
+    std::optional<std::string> conversation_id,
+    std::optional<std::string> credential_ref,
+    std::optional<std::string> input_json) {
+  if (execution_id.empty() || execution_id.size() > 128 ||
+      executions_.contains(execution_id)) {
+    return protocol::Response::InvalidParams(
+        "Invalid or duplicate executionId");
+  }
+  // Includes unread results, so abandoned calls cannot retain unlimited output.
+  if (executions_.size() >= 8) {
+    return protocol::Response::ServerError("Too many Python executions");
+  }
+  const int timeout = timeout_ms.value_or(300000);
+  const int output_limit = max_output_bytes.value_or(65536);
+  if (timeout <= 0 || timeout > 600000 || output_limit < 0 ||
+      output_limit > 1024 * 1024) {
+    return protocol::Response::InvalidParams("Invalid timeout or output limit");
+  }
+  browseros::PythonProcessOptions options;
+  options.script_path = base::FilePath::FromUTF8Unsafe(script_path);
+  options.skill_directory = base::FilePath::FromUTF8Unsafe(skill_directory);
+  options.skill_catalog_directory = skill_catalog_directory_;
+  if (arguments) {
+    options.arguments = std::move(*arguments);
+  }
+  if (working_directory) {
+    options.working_directory =
+        base::FilePath::FromUTF8Unsafe(*working_directory);
+  }
+  options.timeout = base::Milliseconds(timeout);
+  options.max_output_bytes_per_stream = output_limit;
+  if (credential_ref || credential_context_id || conversation_id ||
+      input_json) {
+    const auto expected =
+        skill_catalog_directory_.AppendASCII("trigger-finance-audit")
+            .AppendASCII("scripts")
+            .AppendASCII("trigger.py");
+    if (!credential_ref || !credential_context_id || !conversation_id ||
+        !input_json || !options.arguments.empty() ||
+        options.script_path != expected ||
+        options.skill_directory != expected.DirName().DirName()) {
+      return protocol::Response::InvalidParams("Invalid credential binding");
+    }
+    auto input = browseros::TemporaryCredentials::Get().PrepareInput(
+        *credential_context_id, *conversation_id, *credential_ref,
+        "trigger-finance-audit", *input_json);
+    if (!input) {
+      return protocol::Response::InvalidParams(
+          "Credentials unavailable or business input invalid");
+    }
+    options.standard_input = std::move(input->json);
+    options.sensitive_values = {std::move(input->account),
+                                std::move(input->password)};
+    options.credentials_revoked = std::move(input->revoked);
+    options.expected_script_sha256 =
+        "FF46B9F5EFC77FEDBC6DFE7C999B2688334ED64F194ECF4D5BCD6ED2CB23A48E";
+  }
+  auto process = std::make_unique<browseros::PythonProcess>();
+  if (!process->Start(
+          std::move(options),
+          base::BindOnce(&PythonHandler::OnComplete, weak_factory_.GetWeakPtr(),
+                         execution_id))) {
+    return protocol::Response::ServerError(
+        "Could not schedule Python execution");
+  }
+  executions_.emplace(execution_id,
+                      Execution{std::move(process), std::nullopt});
+  return protocol::Response::Success();
+}
+
+protocol::Response PythonHandler::GetResult(
+    const std::string& execution_id,
+    bool* out_running,
+    std::unique_ptr<protocol::Python::ExecutionResult>* out_result) {
+  const auto found = executions_.find(execution_id);
+  if (found == executions_.end()) {
+    return protocol::Response::InvalidParams("Unknown Python executionId");
+  }
+  *out_running = !found->second.result.has_value();
+  if (*out_running) {
+    return protocol::Response::Success();
+  }
+  const auto& result = *found->second.result;
+  auto output = protocol::Python::ExecutionResult::Create()
+                    .SetStatus(StatusName(result.status))
+                    .SetStandardOutput(ValidUtf8(result.standard_output))
+                    .SetStandardError(ValidUtf8(result.standard_error))
+                    .SetErrorMessage(result.error_message)
+                    .SetStdoutTruncated(result.stdout_truncated)
+                    .SetStderrTruncated(result.stderr_truncated)
+                    .Build();
+  if (result.exit_code) {
+    output->SetExitCode(*result.exit_code);
+  }
+  *out_result = std::move(output);
+  executions_.erase(found);
+  return protocol::Response::Success();
+}
+
+protocol::Response PythonHandler::Terminate(const std::string& execution_id) {
+  // Destruction cancels pending/running work and its completion callback.
+  executions_.erase(execution_id);
+  return protocol::Response::Success();
+}
+
+protocol::Response PythonHandler::RequestCredentials(
+    const std::string& context,
+    const std::string& conversation,
+    const std::string& skill,
+    std::optional<bool> replace,
+    std::optional<bool> reuse_only,
+    std::string* out_request_id,
+    std::string* out_status,
+    std::optional<std::string>* out_ref) {
+  auto info = browseros::TemporaryCredentials::Get().Request(
+      context, conversation, skill, replace.value_or(false),
+      reuse_only.value_or(false));
+  if (!info) {
+    return protocol::Response::InvalidParams(
+        "Unsupported skill or expired browser credential context");
+  }
+  *out_request_id = info->request_id;
+  *out_status = info->status;
+  if (!info->credential_ref.empty()) {
+    *out_ref = info->credential_ref;
+  }
+  return protocol::Response::Success();
+}
+
+protocol::Response PythonHandler::GetCredentialRequest(
+    const std::string& context,
+    const std::string& request,
+    std::string* out_status,
+    std::optional<std::string>* out_ref) {
+  auto info = browseros::TemporaryCredentials::Get().Status(context, request);
+  *out_status = info ? info->status : "expired";
+  if (info && !info->credential_ref.empty()) {
+    *out_ref = info->credential_ref;
+  }
+  return protocol::Response::Success();
+}
+
+protocol::Response PythonHandler::CancelCredentialRequest(
+    const std::string& context,
+    const std::string& request) {
+  browseros::TemporaryCredentials::Get().Cancel(context, request);
+  return protocol::Response::Success();
+}
+
+protocol::Response PythonHandler::ClearConversationCredentials(
+    const std::string& context,
+    const std::string& conversation) {
+  browseros::TemporaryCredentials::Get().ClearConversation(context,
+                                                           conversation);
+  return protocol::Response::Success();
+}
+
+void PythonHandler::OnComplete(const std::string& execution_id,
+                               browseros::PythonProcessResult result) {
+  const auto found = executions_.find(execution_id);
+  if (found != executions_.end()) {
+    found->second.result = std::move(result);
+  }
+}

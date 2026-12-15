diff --git a/chrome/browser/devtools/protocol/python_handler.cc b/chrome/browser/devtools/protocol/python_handler.cc
new file mode 100644
index 0000000000..9864b6cc73
--- /dev/null
+++ b/chrome/browser/devtools/protocol/python_handler.cc
@@ -0,0 +1,145 @@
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
+    std::optional<int> max_output_bytes) {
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
+void PythonHandler::OnComplete(const std::string& execution_id,
+                               browseros::PythonProcessResult result) {
+  const auto found = executions_.find(execution_id);
+  if (found != executions_.end()) {
+    found->second.result = std::move(result);
+  }
+}

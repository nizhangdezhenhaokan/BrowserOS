diff --git a/chrome/browser/browseros/python/python_process_win.cc b/chrome/browser/browseros/python/python_process_win.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_process_win.cc
@@ -0,0 +1,541 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/python/python_process.h"
+
+#include <windows.h>
+
+#include <algorithm>
+#include <array>
+#include <atomic>
+#include <utility>
+
+#include "base/base_paths.h"
+#include "base/files/file_util.h"
+#include "base/functional/bind.h"
+#include "base/json/json_writer.h"
+#include "base/location.h"
+#include "base/memory/ref_counted.h"
+#include "base/path_service.h"
+#include "base/process/launch.h"
+#include "base/process/process.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/strings/string_util.h"
+#include "base/strings/stringprintf.h"
+#include "base/strings/utf_string_conversions.h"
+#include "base/task/task_traits.h"
+#include "base/task/thread_pool.h"
+#include "base/threading/scoped_blocking_call.h"
+#include "base/win/scoped_handle.h"
+#include "chrome/browser/browseros/core/temporary_credentials.h"
+#include "chrome/browser/browseros/python/python_collection_broker_win.h"
+#include "chrome/browser/browseros/python/python_sandbox_win.h"
+#include "crypto/hash.h"
+
+namespace browseros {
+namespace {
+
+constexpr auto kPollInterval = base::Milliseconds(10);
+constexpr auto kTerminationWait = base::Seconds(5);
+constexpr auto kDrainTimeout = base::Seconds(1);
+constexpr int kForcedExitCode = 1;
+
+std::string SystemError(const char* operation) {
+  return base::StringPrintf("%s (Win32 error %lu)", operation,
+                            ::GetLastError());
+}
+
+struct OutputPipe {
+  bool Create() {
+    SECURITY_ATTRIBUTES attributes = {sizeof(attributes), nullptr, TRUE};
+    HANDLE read_handle = nullptr;
+    HANDLE write_handle = nullptr;
+    if (!::CreatePipe(&read_handle, &write_handle, &attributes, 64 * 1024)) {
+      return false;
+    }
+    read.Set(read_handle);
+    write.Set(write_handle);
+    return ::SetHandleInformation(read.get(), HANDLE_FLAG_INHERIT, 0);
+  }
+
+  // A bounded read from each stream prevents starvation and lets the worker
+  // check the deadline/cancellation even when a script continuously prints.
+  bool ReadAvailable(size_t limit, bool* read_any, std::string* error) {
+    DWORD available = 0;
+    if (!::PeekNamedPipe(read.get(), nullptr, 0, nullptr, &available,
+                         nullptr)) {
+      if (::GetLastError() == ERROR_BROKEN_PIPE) {
+        return true;
+      }
+      *error = SystemError("PeekNamedPipe failed");
+      return false;
+    }
+    if (!available) {
+      return true;
+    }
+    std::array<char, 16384> buffer;
+    DWORD count = 0;
+    if (!::ReadFile(read.get(), buffer.data(),
+                    std::min(available, static_cast<DWORD>(buffer.size())),
+                    &count, nullptr)) {
+      if (::GetLastError() == ERROR_BROKEN_PIPE) {
+        return true;
+      }
+      *error = SystemError("ReadFile failed");
+      return false;
+    }
+    const size_t retained = std::min<size_t>(count, limit - output.size());
+    output.append(buffer.data(), retained);
+    truncated |= retained < count;
+    *read_any |= count != 0;
+    return true;
+  }
+
+  base::win::ScopedHandle read;
+  base::win::ScopedHandle write;
+  std::string output;
+  bool truncated = false;
+};
+
+bool IsFile(const base::FilePath& path) {
+  base::File::Info info;
+  return base::GetFileInfo(path, &info) && !info.is_directory;
+}
+
+std::wstring SerializeCommandLine(const base::CommandLine& command_line) {
+  std::wstring serialized;
+  for (const auto& argument : command_line.argv()) {
+    if (!serialized.empty()) {
+      serialized += L' ';
+    }
+    // CommandLine's normal serialization drops empty arguments on Windows.
+    if (argument.empty()) {
+      serialized += L"\"\"";
+    } else if (argument.find_first_of(L" \t\\\"") == std::wstring::npos) {
+      // No shell is involved, so tokens such as %1 remain literal arguments.
+      serialized += argument;
+    } else {
+      serialized += base::CommandLine::QuoteForCommandLineToArgvW(argument);
+    }
+  }
+  return serialized;
+}
+
+}  // namespace
+
+struct PythonProcess::State : public base::RefCountedThreadSafe<State> {
+  std::atomic_bool terminate_requested{false};
+
+ private:
+  friend class base::RefCountedThreadSafe<State>;
+  ~State() = default;
+};
+
+base::FilePath GetBundledPythonExecutablePath() {
+  base::FilePath directory;
+  if (!base::PathService::Get(base::DIR_EXE, &directory)) {
+    return {};
+  }
+  return directory.AppendASCII("python_runtime").AppendASCII("python.exe");
+}
+
+PythonProcess::PythonProcess() = default;
+
+PythonProcess::~PythonProcess() {
+  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
+  Terminate();
+}
+
+bool PythonProcess::Start(PythonProcessOptions options,
+                          CompletionCallback callback) {
+  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
+  if (state_ || !callback) {
+    return false;
+  }
+  state_ = base::MakeRefCounted<State>();
+  completion_callback_ = std::move(callback);
+  if (!base::ThreadPool::PostTaskAndReplyWithResult(
+          FROM_HERE,
+          {base::MayBlock(), base::WithBaseSyncPrimitives(),
+           base::TaskPriority::USER_VISIBLE,
+           base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
+          base::BindOnce(&PythonProcess::Run, std::move(options), state_),
+          base::BindOnce(&PythonProcess::OnComplete,
+                         weak_factory_.GetWeakPtr()))) {
+    state_.reset();
+    completion_callback_.Reset();
+    return false;
+  }
+  return true;
+}
+
+bool PythonProcess::IsRunning() const {
+  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
+  return state_ != nullptr;
+}
+
+void PythonProcess::Terminate() {
+  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
+  if (state_) {
+    state_->terminate_requested.store(true, std::memory_order_relaxed);
+  }
+}
+
+void PythonProcess::OnComplete(PythonProcessResult result) {
+  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
+  state_.reset();
+  // The callback may destroy this runner or start the next invocation.
+  auto callback = std::move(completion_callback_);
+  std::move(callback).Run(std::move(result));
+}
+
+PythonProcessResult PythonProcess::Run(PythonProcessOptions options,
+                                       scoped_refptr<State> state) {
+  auto result = RunImpl(options, state);
+  for (auto& secret : options.sensitive_values) {
+    if (!secret.empty()) {
+      auto encoded = base::WriteJson(base::Value(secret));
+      std::string ascii_encoded;
+      if (encoded) {
+        for (char16_t character :
+             base::UTF8ToUTF16(encoded->substr(1, encoded->size() - 2))) {
+          if (character > 127) {
+            ascii_encoded += base::StringPrintf("\\u%04x", character);
+          } else {
+            ascii_encoded += static_cast<char>(character);
+          }
+        }
+      }
+      for (std::string* output :
+           {&result.standard_output, &result.standard_error,
+            &result.error_message}) {
+        base::ReplaceSubstringsAfterOffset(output, 0, secret, "[REDACTED]");
+        if (encoded && encoded->size() > 2) {
+          base::ReplaceSubstringsAfterOffset(
+              output, 0, encoded->substr(1, encoded->size() - 2), "[REDACTED]");
+          base::ReplaceSubstringsAfterOffset(output, 0, ascii_encoded,
+                                             "[REDACTED]");
+        }
+      }
+      if (encoded) {
+        WipeCredentialString(*encoded);
+      }
+      WipeCredentialString(ascii_encoded);
+    }
+    WipeCredentialString(secret);
+  }
+  if (!options.sensitive_values.empty()) {
+    if (result.stdout_truncated) {
+      result.standard_output = "[Sensitive output truncated]";
+    }
+    if (result.stderr_truncated) {
+      result.standard_error = "[Sensitive output truncated]";
+    }
+  }
+  WipeCredentialString(options.standard_input);
+  return result;
+}
+
+PythonProcessResult PythonProcess::RunImpl(PythonProcessOptions& options,
+                                           scoped_refptr<State> state) {
+  PythonProcessResult result;
+  if (state->terminate_requested.load(std::memory_order_relaxed) ||
+      (options.credentials_revoked && options.credentials_revoked->load())) {
+    result.status = PythonProcessStatus::kTerminated;
+    return result;
+  }
+  if (!options.script_path.IsAbsolute() || !IsFile(options.script_path) ||
+      options.timeout <= base::TimeDelta() ||
+      options.timeout > base::Minutes(10) ||
+      !options.skill_directory.IsAbsolute()) {
+    result.status = PythonProcessStatus::kInvalidOptions;
+    result.error_message =
+        "An absolute script, skill directory and timeout of 1..600000 ms are "
+        "required";
+    return result;
+  }
+  for (const auto& argument : options.arguments) {
+    if (argument.find('\0') != std::string::npos ||
+        !base::IsStringUTF8(argument)) {
+      result.status = PythonProcessStatus::kInvalidOptions;
+      result.error_message = "Script arguments must be UTF-8 without NUL bytes";
+      return result;
+    }
+  }
+  if (options.working_directory.empty()) {
+    options.working_directory = options.script_path.DirName();
+  }
+  if (!options.working_directory.IsAbsolute() ||
+      !base::DirectoryExists(options.working_directory)) {
+    result.status = PythonProcessStatus::kInvalidOptions;
+    result.error_message =
+        "Working directory must be an existing absolute directory";
+    return result;
+  }
+  const base::FilePath interpreter = GetBundledPythonExecutablePath();
+  if (interpreter.empty() || !IsFile(interpreter)) {
+    result.status = PythonProcessStatus::kInterpreterNotFound;
+    result.error_message = "Bundled python_runtime/python.exe was not found";
+    return result;
+  }
+
+  base::FilePath root;
+  base::FilePath script;
+  base::FilePath working_directory;
+  base::FilePath runtime_directory;
+  if (!base::NormalizeFilePath(options.skill_directory, &root) ||
+      !base::DirectoryExists(root) ||
+      !base::NormalizeFilePath(options.script_path, &script) ||
+      !base::NormalizeFilePath(options.working_directory, &working_directory) ||
+      !base::NormalizeFilePath(interpreter.DirName(), &runtime_directory) ||
+      !root.IsParent(script) ||
+      (root != working_directory && !root.IsParent(working_directory)) ||
+      root == runtime_directory || root.IsParent(runtime_directory) ||
+      runtime_directory.IsParent(root)) {
+    result.status = PythonProcessStatus::kInvalidOptions;
+    result.error_message =
+        "Script and working directory must stay inside the skill directory";
+    return result;
+  }
+  options.script_path = script;
+  options.working_directory = working_directory;
+  if (options.standard_input.size() > 32768) {
+    result.status = PythonProcessStatus::kInvalidOptions;
+    result.error_message = "Standard input is too large";
+    return result;
+  }
+  if (!options.expected_script_sha256.empty()) {
+    std::string script_source;
+    if (!base::ReadFileToString(script, &script_source)) {
+      result.status = PythonProcessStatus::kInvalidOptions;
+      result.error_message = "Trusted credential script cannot be read";
+      return result;
+    }
+    base::ReplaceSubstringsAfterOffset(&script_source, 0, "\r\n", "\n");
+    if (base::HexEncode(crypto::hash::Sha256(script_source)) !=
+        options.expected_script_sha256) {
+      result.status = PythonProcessStatus::kInvalidOptions;
+      result.error_message =
+          "Credential execution requires the unmodified bundled skill script";
+      return result;
+    }
+  }
+  const auto bootstrap = runtime_directory.AppendASCII("browseros_python.py");
+  if (!IsFile(bootstrap)) {
+    result.status = PythonProcessStatus::kLaunchFailed;
+    result.error_message = "Bundled Python execution bootstrap was not found";
+    return result;
+  }
+  if (!options.skill_catalog_directory.empty()) {
+    base::FilePath catalog;
+    const auto manifest = root.AppendASCII("SKILL.md");
+    if (base::IsLink(options.skill_catalog_directory) ||
+        base::IsLink(options.skill_directory) ||
+        !base::NormalizeFilePath(options.skill_catalog_directory, &catalog) ||
+        root.DirName() != catalog || !IsFile(manifest) ||
+        base::IsLink(manifest) ||
+        base::PathExists(root.AppendASCII(".disabled"))) {
+      result.status = PythonProcessStatus::kInvalidOptions;
+      result.error_message =
+          "An enabled skill inside the browser's skill catalog is required";
+      return result;
+    }
+  }
+  PythonSandbox sandbox;
+  if (!sandbox.Initialize(root, runtime_directory, &result.error_message)) {
+    result.status = PythonProcessStatus::kLaunchFailed;
+    return result;
+  }
+
+  OutputPipe stdout_pipe;
+  OutputPipe stderr_pipe;
+  PythonCollectionBroker broker;
+  SECURITY_ATTRIBUTES attributes = {sizeof(attributes), nullptr, TRUE};
+  base::win::ScopedHandle stdin_handle;
+  base::win::ScopedHandle stdin_write;
+  if (options.standard_input.empty()) {
+    stdin_handle.Set(::CreateFileW(
+        L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &attributes,
+        OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
+  } else {
+    HANDLE read_handle = nullptr;
+    HANDLE write_handle = nullptr;
+    if (::CreatePipe(&read_handle, &write_handle, &attributes, 65536)) {
+      stdin_handle.Set(read_handle);
+      stdin_write.Set(write_handle);
+      ::SetHandleInformation(stdin_write.get(), HANDLE_FLAG_INHERIT, 0);
+    }
+  }
+  if (!stdin_handle.is_valid() || !stdout_pipe.Create() ||
+      !stderr_pipe.Create() || !broker.Initialize()) {
+    result.status = PythonProcessStatus::kLaunchFailed;
+    result.error_message = SystemError("Could not create redirected stdio");
+    return result;
+  }
+
+  // LaunchProcess assigns the script to this job. Closing it kills remaining
+  // descendants, including children that inherited the stdout/stderr handles.
+  base::win::ScopedHandle job(::CreateJobObjectW(nullptr, nullptr));
+  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {};
+  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
+  if (!job.is_valid() ||
+      !::SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation,
+                                 &limits, sizeof(limits))) {
+    result.status = PythonProcessStatus::kLaunchFailed;
+    result.error_message =
+        SystemError("Could not configure Python process job");
+    return result;
+  }
+
+  base::CommandLine command_line(interpreter);
+  command_line.AppendArg("-I");
+  command_line.AppendArg("-B");
+  command_line.AppendArg("-u");
+  command_line.AppendArg("-X");
+  command_line.AppendArg("utf8");
+  command_line.AppendArg("--");
+  command_line.AppendArgPath(bootstrap);
+  base::LaunchOptions launch_options;
+  launch_options.current_directory = options.working_directory;
+  launch_options.start_hidden = true;
+  launch_options.job_handle = job.get();
+  launch_options.app_container_capabilities = sandbox.capabilities();
+  launch_options.low_privilege_app_container = true;
+  launch_options.stdin_handle = stdin_handle.get();
+  launch_options.stdout_handle = stdout_pipe.write.get();
+  launch_options.stderr_handle = stderr_pipe.write.get();
+  launch_options.handles_to_inherit = {
+      stdin_handle.get(), stdout_pipe.write.get(), stderr_pipe.write.get()};
+  broker.ConfigureLaunch(command_line, launch_options);
+  command_line.AppendArgPath(options.script_path);
+  for (const auto& argument : options.arguments) {
+    command_line.AppendArg(argument);
+  }
+  if (state->terminate_requested.load(std::memory_order_relaxed) ||
+      (options.credentials_revoked && options.credentials_revoked->load())) {
+    result.status = PythonProcessStatus::kTerminated;
+    return result;
+  }
+  base::Process process =
+      base::LaunchProcess(SerializeCommandLine(command_line), launch_options);
+  if (!process.IsValid()) {
+    result.status = PythonProcessStatus::kLaunchFailed;
+    result.error_message = SystemError("base::LaunchProcess failed");
+    return result;
+  }
+  stdin_handle.Close();
+  stdout_pipe.write.Close();
+  stderr_pipe.write.Close();
+  broker.OnLaunched();
+  if (stdin_write.is_valid()) {
+    if (options.credentials_revoked && options.credentials_revoked->load()) {
+      process.Terminate(kForcedExitCode, false);
+      result.status = PythonProcessStatus::kTerminated;
+      return result;
+    }
+    DWORD written = 0;
+    const bool delivered =
+        ::WriteFile(stdin_write.get(), options.standard_input.data(),
+                    static_cast<DWORD>(options.standard_input.size()), &written,
+                    nullptr) &&
+        written == options.standard_input.size();
+    stdin_write.Close();
+    WipeCredentialString(options.standard_input);
+    if (!delivered) {
+      process.Terminate(kForcedExitCode, false);
+      result.status = PythonProcessStatus::kIoError;
+      result.error_message = "Could not deliver script standard input";
+      return result;
+    }
+  }
+
+  base::ScopedBlockingCall blocking_call(FROM_HERE,
+                                         base::BlockingType::WILL_BLOCK);
+
+  const base::TimeTicks deadline =
+      options.timeout == base::TimeDelta::Max()
+          ? base::TimeTicks::Max()
+          : base::TimeTicks::Now() + options.timeout;
+  int exit_code = 0;
+  for (;;) {
+    bool read_any = false;
+    if (!stdout_pipe.ReadAvailable(options.max_output_bytes_per_stream,
+                                   &read_any, &result.error_message) ||
+        !stderr_pipe.ReadAvailable(options.max_output_bytes_per_stream,
+                                   &read_any, &result.error_message)) {
+      result.status = PythonProcessStatus::kIoError;
+      break;
+    }
+    if (process.WaitForExitWithTimeout(base::TimeDelta(), &exit_code)) {
+      result.exit_code = exit_code;
+      break;
+    }
+    if (state->terminate_requested.load(std::memory_order_relaxed) ||
+        (options.credentials_revoked && options.credentials_revoked->load())) {
+      result.status = PythonProcessStatus::kTerminated;
+      break;
+    }
+    const auto now = base::TimeTicks::Now();
+    if (now >= deadline) {
+      result.status = PythonProcessStatus::kTimedOut;
+      break;
+    }
+    broker.Poll();
+    const auto wait =
+        read_any ? base::TimeDelta() : std::min(kPollInterval, deadline - now);
+    if (process.WaitForExitWithTimeout(wait, &exit_code)) {
+      result.exit_code = exit_code;
+      break;
+    }
+  }
+
+  if (!result.exit_code.has_value()) {
+    process.Terminate(kForcedExitCode, false);
+  }
+  job.Close();
+  if (!result.exit_code.has_value()) {
+    if (process.WaitForExitWithTimeout(kTerminationWait, &exit_code)) {
+      result.exit_code = exit_code;
+    } else {
+      if (!result.error_message.empty()) {
+        result.error_message += "; ";
+      }
+      result.error_message +=
+          "Python process termination could not be confirmed";
+    }
+  }
+  // Never wait for pipe EOF: descendants may still be closing inherited
+  // handles. A bounded final drain also covers processes that escaped the job
+  // themselves.
+  const auto drain_deadline = base::TimeTicks::Now() + kDrainTimeout;
+  for (;;) {
+    bool read_any = false;
+    if (!stdout_pipe.ReadAvailable(options.max_output_bytes_per_stream,
+                                   &read_any, &result.error_message) ||
+        !stderr_pipe.ReadAvailable(options.max_output_bytes_per_stream,
+                                   &read_any, &result.error_message)) {
+      if (result.status == PythonProcessStatus::kExited) {
+        result.status = PythonProcessStatus::kIoError;
+      }
+      break;
+    }
+    if (!read_any) {
+      break;
+    }
+    if (base::TimeTicks::Now() >= drain_deadline) {
+      result.error_message = "Python output drain exceeded its deadline";
+      if (result.status == PythonProcessStatus::kExited) {
+        result.status = PythonProcessStatus::kIoError;
+      }
+      break;
+    }
+  }
+  result.standard_output = std::move(stdout_pipe.output);
+  result.standard_error = std::move(stderr_pipe.output);
+  result.stdout_truncated = stdout_pipe.truncated;
+  result.stderr_truncated = stderr_pipe.truncated;
+  return result;
+}
+
+}  // namespace browseros

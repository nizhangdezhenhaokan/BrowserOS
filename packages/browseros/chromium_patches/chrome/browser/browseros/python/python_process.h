diff --git a/chrome/browser/browseros/python/python_process.h b/chrome/browser/browseros/python/python_process.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_process.h
@@ -0,0 +1,120 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_PROCESS_H_
+#define CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_PROCESS_H_
+
+#include <stddef.h>
+
+#include <atomic>
+#include <memory>
+#include <optional>
+#include <string>
+#include <vector>
+
+#include "base/files/file_path.h"
+#include "base/functional/callback.h"
+#include "base/memory/scoped_refptr.h"
+#include "base/memory/weak_ptr.h"
+#include "base/sequence_checker.h"
+#include "base/time/time.h"
+
+namespace browseros {
+
+// Resolves DIR_EXE/python_runtime/python.exe without probing PATH or the
+// registry. Start() checks that this file exists on its worker sequence.
+base::FilePath GetBundledPythonExecutablePath();
+
+enum class PythonProcessStatus {
+  kExited,
+  kTimedOut,
+  kTerminated,
+  kInvalidOptions,
+  kInterpreterNotFound,
+  kLaunchFailed,
+  kIoError,
+};
+
+struct PythonProcessOptions {
+  // Must be an absolute path to an existing script file.
+  base::FilePath script_path;
+  // UTF-8 arguments, passed individually without invoking a shell.
+  std::vector<std::string> arguments;
+  // Native-only secret payload. Never exposed as protocol/model arguments.
+  std::string standard_input;
+  std::vector<std::string> sensitive_values;
+  std::shared_ptr<std::atomic_bool> credentials_revoked;
+  std::string expected_script_sha256;
+  // Empty means the script's directory; otherwise must be an absolute
+  // directory.
+  base::FilePath working_directory;
+  // Required filesystem boundary. Script and working directory must be inside
+  // this existing directory. The child receives only this directory's write
+  // permission, plus read access to bundled Python and necessary OS resources.
+  base::FilePath skill_directory;
+  // Optional trusted catalog boundary set by the browser's CDP adapter, never
+  // by model input. If set, require an enabled direct child containing
+  // SKILL.md.
+  base::FilePath skill_catalog_directory;
+  // Execution time after launch. Must be positive and at most ten minutes.
+  base::TimeDelta timeout = base::Minutes(5);
+  // Excess output is drained and discarded so the child cannot block on a full
+  // pipe. The result flags report truncation independently for each stream.
+  size_t max_output_bytes_per_stream = 4 * 1024 * 1024;
+};
+
+struct PythonProcessResult {
+  PythonProcessStatus status = PythonProcessStatus::kExited;
+  // Missing if the process was not launched or its exit could not be observed.
+  std::optional<int> exit_code;
+  // Raw bytes. Python text output uses UTF-8; truncation may split a code
+  // point.
+  std::string standard_output;
+  std::string standard_error;
+  // Launcher/transport errors, separate from Python's stderr and exit code.
+  std::string error_message;
+  bool stdout_truncated = false;
+  bool stderr_truncated = false;
+};
+
+// Windows bundled-Python runner. Use all methods on the owning sequence, which
+// must have a current default task runner. Work and pipe reads run in
+// ThreadPool. One instance owns one invocation at a time and may be reused
+// after completion. Destroying the runner requests termination and cancels the
+// completion callback.
+class PythonProcess {
+ public:
+  using CompletionCallback = base::OnceCallback<void(PythonProcessResult)>;
+
+  PythonProcess();
+  PythonProcess(const PythonProcess&) = delete;
+  PythonProcess& operator=(const PythonProcess&) = delete;
+  ~PythonProcess();
+
+  // Returns false if busy, callback is empty, or task posting fails. No
+  // callback is run on rejection. Accepted calls finish asynchronously on this
+  // sequence, including validation and launch failures. Native callers may
+  // provide a bounded stdin payload; stdin is closed after that payload.
+  bool Start(PythonProcessOptions options, CompletionCallback callback);
+  bool IsRunning() const;
+  // Nonblocking; also cancels an invocation that has not launched yet.
+  void Terminate();
+
+ private:
+  struct State;
+  static PythonProcessResult Run(PythonProcessOptions options,
+                                 scoped_refptr<State> state);
+  static PythonProcessResult RunImpl(PythonProcessOptions& options,
+                                     scoped_refptr<State> state);
+  void OnComplete(PythonProcessResult result);
+
+  SEQUENCE_CHECKER(sequence_checker_);
+  scoped_refptr<State> state_;
+  CompletionCallback completion_callback_;
+  base::WeakPtrFactory<PythonProcess> weak_factory_{this};
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_PROCESS_H_

diff --git a/chrome/browser/browseros/python/python_process_unittest.cc b/chrome/browser/browseros/python/python_process_unittest.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_process_unittest.cc
@@ -0,0 +1,358 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/python/python_process.h"
+
+#include <memory>
+#include <string>
+#include <string_view>
+#include <utility>
+
+#include "base/base_paths.h"
+#include "base/files/file_util.h"
+#include "base/files/scoped_temp_dir.h"
+#include "base/functional/callback_helpers.h"
+#include "base/location.h"
+#include "base/process/process.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/strings/stringprintf.h"
+#include "base/test/run_until.h"
+#include "base/test/scoped_path_override.h"
+#include "base/test/task_environment.h"
+#include "base/test/test_future.h"
+#include "base/threading/thread_restrictions.h"
+#include "base/timer/timer.h"
+#include "testing/gtest/include/gtest/gtest.h"
+
+namespace browseros {
+namespace {
+
+using Status = PythonProcessStatus;
+using ResultFuture = base::test::TestFuture<PythonProcessResult>;
+
+bool WaitForPidFile(const base::FilePath& path) {
+  // File creation on a worker does not wake the main sequence by itself.
+  base::RepeatingTimer wakeups;
+  wakeups.Start(FROM_HERE, base::Milliseconds(10), base::DoNothing());
+  return base::test::RunUntil([&] {
+    std::string content;
+    unsigned int pid = 0;
+    return base::ReadFileToString(path, &content) &&
+           base::StringToUint(content, &pid) && pid != 0;
+  });
+}
+
+base::Process ObserveProcess(const base::FilePath& pid_file) {
+  std::string text;
+  EXPECT_TRUE(base::ReadFileToString(pid_file, &text));
+  unsigned int pid = 0;
+  EXPECT_TRUE(base::StringToUint(text, &pid));
+  return base::Process::Open(pid);
+}
+
+class PythonProcessTest : public testing::Test {
+ protected:
+  void SetUp() override {
+    ASSERT_TRUE(temp_.CreateUniqueTempDir());
+    ASSERT_TRUE(base::PathExists(GetBundledPythonExecutablePath()));
+  }
+
+  PythonProcessOptions Script(std::string_view source) {
+    PythonProcessOptions options;
+    options.script_path = temp_.GetPath().Append(
+        base::FilePath::FromUTF8Unsafe("脚本 with spaces.py"));
+    EXPECT_TRUE(base::WriteFile(options.script_path, source));
+    return options;
+  }
+
+  base::test::TaskEnvironment task_environment_;
+  base::ScopedTempDir temp_;
+};
+
+TEST_F(PythonProcessTest, ResolvesBesideExecutableInsteadOfCurrentDirectory) {
+  base::ScopedPathOverride directory(base::DIR_EXE, temp_.GetPath());
+  EXPECT_EQ(
+      GetBundledPythonExecutablePath(),
+      temp_.GetPath().AppendASCII("python_runtime").AppendASCII("python.exe"));
+}
+
+TEST_F(PythonProcessTest, MissingInterpreterDoesNotFallBackToHostPython) {
+  auto options = Script("print('must not run')\n");
+  base::ScopedPathOverride directory(base::DIR_EXE, temp_.GetPath());
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kInterpreterNotFound);
+  EXPECT_FALSE(result.exit_code.has_value());
+  EXPECT_TRUE(result.standard_output.empty());
+  EXPECT_FALSE(result.error_message.empty());
+}
+
+TEST_F(PythonProcessTest, CapturesUtf8StreamsAndNonzeroExitSeparately) {
+  auto options = Script(
+      "import sys\nprint('stdout 汉字')\n"
+      "print('stderr 中文', file=sys.stderr)\nsys.exit(7)\n");
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_TRUE(runner.IsRunning());
+  const auto& result = future.Get();
+  EXPECT_FALSE(runner.IsRunning());
+  EXPECT_EQ(result.status, Status::kExited);
+  ASSERT_TRUE(result.exit_code.has_value());
+  EXPECT_EQ(*result.exit_code, 7);
+  EXPECT_EQ(result.standard_output, "stdout 汉字\r\n");
+  EXPECT_EQ(result.standard_error, "stderr 中文\r\n");
+  EXPECT_TRUE(result.error_message.empty());
+}
+
+TEST_F(PythonProcessTest, PreservesArgumentsAndDoesNotUseAShell) {
+  auto options = Script("import sys\nprint('|'.join(sys.argv[1:]), end='')\n");
+  options.arguments = {"",       "a b",  "quote\"inside", "ends\\",
+                       "",       "中文", "& | > literal", "%1",
+                       "%PATH%", ""};
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kExited);
+  EXPECT_EQ(result.exit_code, 0);
+  EXPECT_EQ(result.standard_output,
+            "|a b|quote\"inside|ends\\||中文|& | > literal|%1|%PATH%|");
+}
+
+TEST_F(PythonProcessTest, UsesRequestedWorkingDirectoryAndBundledPackages) {
+  auto options = Script(
+      "import pathlib, fastapi, psycopg2\n"
+      "pathlib.Path('cwd_probe.txt').write_text('bundled')\n"
+      "print('packages loaded', end='')\n");
+  options.working_directory = temp_.GetPath().AppendASCII("working directory");
+  ASSERT_TRUE(base::CreateDirectory(options.working_directory));
+  const auto marker = options.working_directory.AppendASCII("cwd_probe.txt");
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kExited) << result.error_message;
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  EXPECT_EQ(result.standard_output, "packages loaded");
+  EXPECT_TRUE(base::PathExists(marker));
+}
+
+TEST_F(PythonProcessTest, ReportsPythonExceptionAsStderrAndExitCode) {
+  auto options = Script("raise ValueError('script failed')\n");
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kExited);
+  EXPECT_EQ(result.exit_code, 1);
+  EXPECT_NE(result.standard_error.find("ValueError: script failed"),
+            std::string::npos);
+  EXPECT_TRUE(result.error_message.empty());
+}
+
+TEST_F(PythonProcessTest, RejectsInvalidOptionsAsynchronously) {
+  auto valid = Script("print('must not run')\n");
+  for (int variant = 0; variant < 5; ++variant) {
+    SCOPED_TRACE(variant);
+    auto options = valid;
+    switch (variant) {
+      case 0:
+        options.script_path = base::FilePath(FILE_PATH_LITERAL("relative.py"));
+        break;
+      case 1:
+        options.script_path = temp_.GetPath().AppendASCII("missing.py");
+        break;
+      case 2:
+        options.timeout = base::TimeDelta();
+        break;
+      case 3:
+        options.working_directory = temp_.GetPath().AppendASCII("missing");
+        break;
+      case 4:
+        options.arguments = {std::string("nul\0argument", 12)};
+        break;
+    }
+    PythonProcess runner;
+    ResultFuture future;
+    ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+    EXPECT_FALSE(future.IsReady());
+    const auto& result = future.Get();
+    EXPECT_EQ(result.status, Status::kInvalidOptions);
+    EXPECT_FALSE(result.exit_code.has_value());
+    EXPECT_FALSE(result.error_message.empty());
+  }
+}
+
+TEST_F(PythonProcessTest, ReportsLaunchFailureWithoutAnExitCode) {
+  auto options = Script("print('must not run')\n");
+  const auto interpreter =
+      temp_.GetPath().AppendASCII("python_runtime").AppendASCII("python.exe");
+  ASSERT_TRUE(base::CreateDirectory(interpreter.DirName()));
+  ASSERT_TRUE(base::WriteFile(interpreter, "not a Windows executable"));
+  base::ScopedPathOverride directory(base::DIR_EXE, temp_.GetPath());
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kLaunchFailed);
+  EXPECT_FALSE(future.Get().exit_code.has_value());
+  EXPECT_FALSE(future.Get().error_message.empty());
+}
+
+TEST_F(PythonProcessTest, RejectsConcurrentStartAndCanBeReused) {
+  auto options = Script("print('run', end='')\n");
+  PythonProcess runner;
+  ResultFuture first;
+  ResultFuture rejected;
+  ASSERT_TRUE(runner.Start(options, first.GetCallback()));
+  EXPECT_FALSE(runner.Start(options, rejected.GetCallback()));
+  EXPECT_EQ(first.Get().exit_code, 0);
+  EXPECT_FALSE(rejected.IsReady());
+  ResultFuture second;
+  ASSERT_TRUE(runner.Start(std::move(options), second.GetCallback()));
+  EXPECT_EQ(second.Get().standard_output, "run");
+}
+
+TEST_F(PythonProcessTest, DrainsBothLargeStreamsAndLimitsCapturedMemory) {
+  auto options = Script(
+      "import os\nfor i in range(256):\n"
+      "    os.write(1, b'A' * 32768)\n    os.write(2, b'B' * 32768)\n");
+  options.max_output_bytes_per_stream = 4096;
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kExited) << result.error_message;
+  EXPECT_EQ(result.exit_code, 0);
+  EXPECT_EQ(result.standard_output, std::string(4096, 'A'));
+  EXPECT_EQ(result.standard_error, std::string(4096, 'B'));
+  EXPECT_TRUE(result.stdout_truncated);
+  EXPECT_TRUE(result.stderr_truncated);
+}
+
+TEST_F(PythonProcessTest, TimesOutAndPreservesAlreadyWrittenOutput) {
+  auto options =
+      Script("import time\nprint('started', flush=True)\ntime.sleep(60)\n");
+  options.timeout = base::Seconds(2);
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kTimedOut);
+  EXPECT_TRUE(result.exit_code.has_value());
+  EXPECT_EQ(result.standard_output, "started\r\n");
+}
+
+TEST_F(PythonProcessTest, ChecksDeadlineWhileOutputIsContinuouslyProduced) {
+  auto options =
+      Script("import os\nwhile True:\n    os.write(1, b'x' * 65536)\n");
+  options.timeout = base::Seconds(2);
+  options.max_output_bytes_per_stream = 1024;
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kTimedOut);
+  EXPECT_EQ(future.Get().standard_output.size(), 1024u);
+  EXPECT_TRUE(future.Get().stdout_truncated);
+}
+
+TEST_F(PythonProcessTest, TerminatesThePythonProcessAndItsChild) {
+  auto options = Script(R"py(
+import pathlib, subprocess, sys, time
+child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'],
+                         stdout=sys.stdout, stderr=sys.stderr)
+pathlib.Path(sys.argv[1]).write_text(str(child.pid))
+print('ready', flush=True)
+time.sleep(60)
+)py");
+  const auto marker = temp_.GetPath().AppendASCII("child_pid.txt");
+  options.arguments = {marker.AsUTF8Unsafe()};
+  options.timeout = base::TimeDelta::Max();
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  ASSERT_TRUE(WaitForPidFile(marker));
+  auto child = ObserveProcess(marker);
+  ASSERT_TRUE(child.IsValid());
+  runner.Terminate();
+  EXPECT_EQ(future.Get().status, Status::kTerminated);
+  base::ScopedAllowBaseSyncPrimitivesForTesting allow_wait;
+  EXPECT_TRUE(child.WaitForExitWithTimeout(base::Seconds(5), nullptr));
+}
+
+TEST_F(PythonProcessTest, RootExitDoesNotWaitForDescendantPipeEof) {
+  auto options = Script(R"py(
+import pathlib, subprocess, sys, time
+child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'],
+                         stdout=sys.stdout, stderr=sys.stderr)
+pathlib.Path(sys.argv[1]).write_text(str(child.pid))
+while not pathlib.Path(sys.argv[2]).exists():
+    time.sleep(0.01)
+print('root exited', flush=True)
+)py");
+  const auto marker = temp_.GetPath().AppendASCII("child_pid.txt");
+  const auto release = temp_.GetPath().AppendASCII("release.txt");
+  options.arguments = {marker.AsUTF8Unsafe(), release.AsUTF8Unsafe()};
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  ASSERT_TRUE(WaitForPidFile(marker));
+  auto child = ObserveProcess(marker);
+  ASSERT_TRUE(child.IsValid());
+  ASSERT_TRUE(base::WriteFile(release, "exit"));
+  EXPECT_EQ(future.Get().status, Status::kExited);
+  EXPECT_EQ(future.Get().exit_code, 0);
+  EXPECT_EQ(future.Get().standard_output, "root exited\r\n");
+  base::ScopedAllowBaseSyncPrimitivesForTesting allow_wait;
+  EXPECT_TRUE(child.WaitForExitWithTimeout(base::Seconds(5), nullptr));
+}
+
+TEST_F(PythonProcessTest, DestructionTerminatesTheProcessAndCancelsCallback) {
+  auto options = Script(R"py(
+import os, pathlib, sys, time
+pathlib.Path(sys.argv[1]).write_text(str(os.getpid()))
+time.sleep(60)
+)py");
+  const auto marker = temp_.GetPath().AppendASCII("pid.txt");
+  options.arguments = {marker.AsUTF8Unsafe()};
+  auto runner = std::make_unique<PythonProcess>();
+  ResultFuture future;
+  ASSERT_TRUE(runner->Start(std::move(options), future.GetCallback()));
+  ASSERT_TRUE(WaitForPidFile(marker));
+  auto process = ObserveProcess(marker);
+  ASSERT_TRUE(process.IsValid());
+  runner.reset();
+  task_environment_.RunUntilIdle();
+  EXPECT_FALSE(future.IsReady());
+  EXPECT_FALSE(process.IsRunning());
+}
+
+TEST(PythonProcessQueuedTest, TerminationBeforeLaunchNeverRunsTheScript) {
+  base::test::TaskEnvironment task_environment(
+      base::test::TaskEnvironment::ThreadPoolExecutionMode::QUEUED);
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+  const auto script = temp.GetPath().AppendASCII("probe.py");
+  const auto marker = temp.GetPath().AppendASCII("must_not_exist.txt");
+  ASSERT_TRUE(base::WriteFile(
+      script,
+      "import pathlib, sys\npathlib.Path(sys.argv[1]).write_text('ran')\n"));
+  PythonProcessOptions options;
+  options.script_path = script;
+  options.arguments = {marker.AsUTF8Unsafe()};
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  runner.Terminate();
+  task_environment.RunUntilIdle();
+  EXPECT_TRUE(future.IsReady());
+  EXPECT_EQ(future.Get().status, Status::kTerminated);
+  EXPECT_FALSE(future.Get().exit_code.has_value());
+  EXPECT_FALSE(base::PathExists(marker));
+}
+
+}  // namespace
+}  // namespace browseros

diff --git a/chrome/browser/devtools/protocol/python_handler_unittest.cc b/chrome/browser/devtools/protocol/python_handler_unittest.cc
new file mode 100644
index 0000000..1dc1148
--- /dev/null
+++ b/chrome/browser/devtools/protocol/python_handler_unittest.cc
@@ -0,0 +1,193 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/devtools/protocol/python_handler.h"
+
+#include <memory>
+#include <string>
+
+#include "base/base_paths.h"
+#include "base/files/file_util.h"
+#include "base/files/scoped_temp_dir.h"
+#include "base/functional/callback_helpers.h"
+#include "base/location.h"
+#include "base/strings/string_util.h"
+#include "base/test/run_until.h"
+#include "base/test/scoped_path_override.h"
+#include "base/test/task_environment.h"
+#include "base/timer/timer.h"
+#include "testing/gtest/include/gtest/gtest.h"
+
+namespace {
+
+class TestChannel : public protocol::FrontendChannel {
+ public:
+  void SendProtocolResponse(int,
+                            std::unique_ptr<protocol::Serializable>) override {}
+  void SendProtocolNotification(
+      std::unique_ptr<protocol::Serializable>) override {}
+  void FlushProtocolNotifications() override {}
+};
+
+class PythonHandlerTest : public testing::Test {
+ protected:
+  void SetUp() override {
+    ASSERT_TRUE(temp_.CreateUniqueTempDir());
+    const auto root =
+        temp_.GetPath().AppendASCII(".skills").AppendASCII("demo");
+    ASSERT_TRUE(base::CreateDirectory(root));
+    ASSERT_TRUE(base::WriteFile(root.AppendASCII("SKILL.md"),
+                                "---\nname: Demo\ndescription: Test\n---\n"));
+    script_ =
+        root.Append(base::FilePath::FromUTF8Unsafe("脚本 with spaces.py"));
+    handler_ = std::make_unique<PythonHandler>(
+        &dispatcher_, temp_.GetPath().AppendASCII(".skills"));
+  }
+
+  protocol::Response Start(const std::string& id,
+                           int timeout = 5000,
+                           int output_limit = 65536) {
+    return handler_->Start(id, script_.AsUTF8Unsafe(),
+                           script_.DirName().AsUTF8Unsafe(),
+                           std::make_unique<protocol::Array<std::string>>(
+                               std::initializer_list<std::string>{"", "中文"}),
+                           std::nullopt, timeout, output_limit);
+  }
+
+  std::unique_ptr<protocol::Python::ExecutionResult> Wait(
+      const std::string& id) {
+    std::unique_ptr<protocol::Python::ExecutionResult> result;
+    base::RepeatingTimer wakeups;
+    wakeups.Start(FROM_HERE, base::Milliseconds(10), base::DoNothing());
+    EXPECT_TRUE(base::test::RunUntil([&] {
+      bool running = true;
+      EXPECT_TRUE(handler_->GetResult(id, &running, &result).IsSuccess());
+      return !running;
+    }));
+    return result;
+  }
+
+  base::test::TaskEnvironment task_environment_;
+  base::ScopedTempDir temp_;
+  base::FilePath script_;
+  TestChannel channel_;
+  protocol::UberDispatcher dispatcher_{&channel_};
+  std::unique_ptr<PythonHandler> handler_;
+};
+
+TEST_F(PythonHandlerTest, ExecutesBundledPythonAndConsumesResult) {
+  ASSERT_TRUE(base::WriteFile(
+      script_,
+      "import sys\nprint('|'.join(sys.argv[1:]), end='')\n"
+      "print('stderr', file=sys.stderr, end='')\nsys.exit(7)\n"));
+  ASSERT_TRUE(Start("first").IsSuccess());
+  EXPECT_TRUE(Start("first").IsError());
+  auto result = Wait("first");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "exited");
+  EXPECT_EQ(result->GetExitCode(-1), 7);
+  EXPECT_EQ(result->GetStandardOutput(), "|中文");
+  EXPECT_EQ(result->GetStandardError(), "stderr");
+  bool running = false;
+  EXPECT_TRUE(handler_->GetResult("first", &running, &result).IsError());
+  EXPECT_TRUE(Start("first").IsSuccess());
+  EXPECT_TRUE(handler_->Terminate("first").IsSuccess());
+  EXPECT_TRUE(handler_->Terminate("first").IsSuccess());
+}
+
+TEST_F(PythonHandlerTest, ReportsMissingInterpreterWithoutHostFallback) {
+  ASSERT_TRUE(base::WriteFile(script_, "print('must not run')\n"));
+  base::ScopedPathOverride missing(base::DIR_EXE, temp_.GetPath());
+  ASSERT_TRUE(Start("missing").IsSuccess());
+  auto result = Wait("missing");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "interpreter_not_found");
+  EXPECT_FALSE(result->HasExitCode());
+  EXPECT_FALSE(result->GetErrorMessage().empty());
+}
+
+TEST_F(PythonHandlerTest, RejectsAnArbitraryDirectoryAsTheSkillBoundary) {
+  ASSERT_TRUE(base::WriteFile(script_, "print('must not run')\n"));
+  ASSERT_TRUE(handler_
+                  ->Start("outside", script_.AsUTF8Unsafe(),
+                          temp_.GetPath().AsUTF8Unsafe(),
+                          std::make_unique<protocol::Array<std::string>>(),
+                          std::nullopt, 5000, 65536)
+                  .IsSuccess());
+  auto result = Wait("outside");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "invalid_options");
+  EXPECT_FALSE(result->HasExitCode());
+}
+
+TEST_F(PythonHandlerTest, RejectsDisabledSkillsEvenForRawProtocolCalls) {
+  ASSERT_TRUE(base::WriteFile(script_, "print('must not run')\n"));
+  ASSERT_TRUE(base::WriteFile(script_.DirName().AppendASCII(".disabled"), ""));
+  ASSERT_TRUE(Start("disabled").IsSuccess());
+  auto result = Wait("disabled");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "invalid_options");
+  EXPECT_FALSE(result->HasExitCode());
+}
+
+TEST_F(PythonHandlerTest, RejectsRetiredSkillsEvenForRawProtocolCalls) {
+  const auto root =
+      script_.DirName().DirName().AppendASCII("Trigger-Finance-Audit");
+  ASSERT_TRUE(base::CreateDirectory(root));
+  ASSERT_TRUE(base::WriteFile(root.AppendASCII("SKILL.md"), "retired"));
+  script_ = root.AppendASCII("main.py");
+  ASSERT_TRUE(base::WriteFile(script_, "print('must not run')\n"));
+  ASSERT_TRUE(Start("retired").IsSuccess());
+  auto result = Wait("retired");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "invalid_options");
+  EXPECT_FALSE(result->HasExitCode());
+}
+
+TEST_F(PythonHandlerTest, TimesOutAndPreservesOutput) {
+  ASSERT_TRUE(base::WriteFile(
+      script_,
+      "import time\nprint('started', end='', flush=True)\ntime.sleep(30)\n"));
+  ASSERT_TRUE(Start("timeout", 2000).IsSuccess());
+  auto result = Wait("timeout");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "timed_out");
+  EXPECT_TRUE(result->HasExitCode());
+  EXPECT_EQ(result->GetStandardOutput(), "started");
+}
+
+TEST_F(PythonHandlerTest, ProducesValidUtf8AndReportsOutputTruncation) {
+  ASSERT_TRUE(base::WriteFile(
+      script_,
+      "import sys\nsys.stdout.buffer.write(b'\\xff' + b'x' * 2000)\n"));
+  ASSERT_TRUE(Start("bytes", 5000, 64).IsSuccess());
+  auto result = Wait("bytes");
+  ASSERT_TRUE(result);
+  EXPECT_EQ(result->GetStatus(), "exited");
+  EXPECT_TRUE(result->GetStdoutTruncated());
+  EXPECT_TRUE(base::IsStringUTF8(result->GetStandardOutput()));
+}
+
+TEST_F(PythonHandlerTest, BoundsRequestsAndKeepsExecutionsSessionLocal) {
+  ASSERT_TRUE(base::WriteFile(script_, "import time\ntime.sleep(30)\n"));
+  EXPECT_TRUE(Start("invalid", 0).IsError());
+  EXPECT_TRUE(Start("invalid", 600001).IsError());
+  EXPECT_TRUE(Start("invalid", 5000, -1).IsError());
+  EXPECT_TRUE(Start("invalid", 5000, 1024 * 1024 + 1).IsError());
+  for (int i = 0; i < 8; ++i) {
+    ASSERT_TRUE(Start(std::to_string(i)).IsSuccess());
+  }
+  EXPECT_TRUE(Start("overflow").IsError());
+  protocol::UberDispatcher other_dispatcher{&channel_};
+  PythonHandler other{&other_dispatcher};
+  bool running = false;
+  std::unique_ptr<protocol::Python::ExecutionResult> result;
+  EXPECT_TRUE(other.GetResult("0", &running, &result).IsError());
+  EXPECT_TRUE(other.Terminate("0").IsSuccess());
+  EXPECT_TRUE(Start("overflow").IsError());
+  EXPECT_TRUE(handler_->Terminate("0").IsSuccess());
+  EXPECT_TRUE(Start("overflow").IsSuccess());
+}
+
+}  // namespace

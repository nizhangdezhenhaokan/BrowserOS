diff --git a/chrome/browser/browseros/server/server_process_launcher_unittest.cc b/chrome/browser/browseros/server/server_process_launcher_unittest.cc
new file mode 100644
index 0000000000000000000000000000000000000000..2b619f776bcb0d2bcba893a232c57668394f3e63
--- /dev/null
+++ b/chrome/browser/browseros/server/server_process_launcher_unittest.cc
@@ -0,0 +1,125 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/server/server_process_launcher.h"
+
+#include "build/build_config.h"
+
+#if BUILDFLAG(IS_WIN)
+#include <windows.h>
+
+#include <utility>
+
+#include "base/command_line.h"
+#include "base/files/scoped_temp_dir.h"
+#include "base/functional/bind.h"
+#include "base/functional/callback_helpers.h"
+#include "base/run_loop.h"
+#include "base/test/task_environment.h"
+#endif
+
+#include "base/test/multiprocess_test.h"
+#include "base/test/test_timeouts.h"
+#include "testing/gtest/include/gtest/gtest.h"
+#include "testing/multiprocess_func_list.h"
+
+namespace browseros {
+namespace {
+
+MULTIPROCESS_TEST_MAIN(ManagedServerChild) {
+  return 0;
+}
+
+#if BUILDFLAG(IS_WIN)
+MULTIPROCESS_TEST_MAIN(ManagedServerNoConsoleChild) {
+  return ::GetConsoleWindow() == nullptr ? 0 : 1;
+}
+#endif
+
+class ServerProcessLauncherTest : public base::MultiProcessTest {};
+
+TEST_F(ServerProcessLauncherTest, ReturnsManagedProcess) {
+  base::Process process =
+      LaunchServerProcess(MakeCmdLine("ManagedServerChild"));
+  ASSERT_TRUE(process.IsValid());
+
+  int exit_code = -1;
+  ASSERT_TRUE(process.WaitForExitWithTimeout(TestTimeouts::action_max_timeout(),
+                                             &exit_code));
+  EXPECT_EQ(0, exit_code);
+}
+
+#if BUILDFLAG(IS_WIN)
+TEST_F(ServerProcessLauncherTest, LaunchesWithoutConsoleWindow) {
+  base::Process process =
+      LaunchServerProcess(MakeCmdLine("ManagedServerNoConsoleChild"));
+  ASSERT_TRUE(process.IsValid());
+
+  int exit_code = -1;
+  ASSERT_TRUE(process.WaitForExitWithTimeout(TestTimeouts::action_max_timeout(),
+                                             &exit_code));
+  EXPECT_EQ(0, exit_code);
+}
+
+TEST_F(ServerProcessLauncherTest, NativeHostInheritsOnlyStdioAndExitsOnEof) {
+  auto exe = base::CommandLine::ForCurrentProcess()->GetSwitchValuePath(
+      kHarnessNativeHost);
+  if (exe.empty()) {
+    GTEST_SKIP() << "Pass --harness-native-host with the compiled C6 Host";
+  }
+  base::test::TaskEnvironment task_environment;
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+
+  // 如果子进程继承这个无关的写端，父端将观察不到管道断开。
+  SECURITY_ATTRIBUTES attributes{sizeof(attributes), nullptr, TRUE};
+  HANDLE read = nullptr;
+  HANDLE write = nullptr;
+  ASSERT_TRUE(::CreatePipe(&read, &write, &attributes, 0));
+  base::win::ScopedHandle sentinel_read(read);
+  base::win::ScopedHandle sentinel_write(write);
+  auto native = LaunchNativeHarnessHost(
+      exe, temp.GetPath().Append(FILE_PATH_LITERAL("native.sqlite")),
+      base::Uuid::GenerateRandomV4());
+  ASSERT_TRUE(native.process.IsValid());
+  base::ScopedClosureRunner cleanup(base::BindOnce(
+      [](base::Process* process) {
+        if (process->IsValid()) {
+          process->Terminate(1, true);
+        }
+      },
+      &native.process));
+
+  sentinel_write.Close();
+  const auto peek = ::PeekNamedPipe(sentinel_read.get(), nullptr, 0, nullptr,
+                                    nullptr, nullptr);
+  const auto error = ::GetLastError();
+  EXPECT_FALSE(peek);
+  EXPECT_EQ(static_cast<DWORD>(ERROR_BROKEN_PIPE), error);
+
+  base::RunLoop ready;
+  std::string epoch;
+  native.channel->Start(
+      native.process.Duplicate(),
+      base::BindOnce(
+          [](base::RunLoop* ready, std::string* epoch, std::string result) {
+            *epoch = std::move(result);
+            ready->Quit();
+          },
+          &ready, &epoch),
+      base::DoNothing());
+  ready.Run();
+  EXPECT_TRUE(base::Uuid::ParseLowercase(epoch).is_valid());
+  native.channel->CloseInput();
+  int exit_code = -1;
+  ASSERT_TRUE(native.process.WaitForExitWithTimeout(
+      TestTimeouts::action_max_timeout(), &exit_code));
+  EXPECT_EQ(0, exit_code);
+  EXPECT_TRUE(native.channel->WaitForDrain());
+  native.process.Close();
+}
+#endif
+
+}  // namespace
+}  // namespace browseros

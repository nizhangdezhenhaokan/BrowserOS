diff --git a/chrome/browser/browseros/server/server_process_launcher_unittest.cc b/chrome/browser/browseros/server/server_process_launcher_unittest.cc
new file mode 100644
index 0000000000..c0082f9aba
--- /dev/null
+++ b/chrome/browser/browseros/server/server_process_launcher_unittest.cc
@@ -0,0 +1,229 @@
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
+#include <tuple>
+#include <utility>
+
+#include "base/command_line.h"
+#include "base/files/file_util.h"
+#include "base/files/scoped_temp_dir.h"
+#include "base/functional/bind.h"
+#include "base/functional/callback_helpers.h"
+#include "base/run_loop.h"
+#include "base/test/scoped_run_loop_timeout.h"
+#include "base/test/task_environment.h"
+#include "base/test/test_future.h"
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
+class NativeHostLauncherTest : public testing::TestWithParam<bool> {};
+
+TEST_P(NativeHostLauncherTest, InheritsOnlyStdioAndExitsOnEof) {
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
+  // 编译 Host 必须回显启动主体，健康模式仍交换原 v1 字段。
+  std::optional<NativeHostPrincipal> principal;
+  if (GetParam()) {
+    principal = NativeHostPrincipal{"integration-profile", "integration-subject"};
+  }
+  auto native = LaunchNativeHarnessHost(
+      exe, temp.GetPath().Append(FILE_PATH_LITERAL("native.sqlite")),
+      base::Uuid::GenerateRandomV4(), std::move(principal));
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
+
+TEST_F(ServerProcessLauncherTest, NativeProductWorkspaceReceipts) {
+  const auto exe = base::CommandLine::ForCurrentProcess()->GetSwitchValuePath(
+      "harness-native-workspace-host");
+  if (exe.empty()) {
+    GTEST_SKIP() << "Pass --harness-native-workspace-host with the product Host";
+  }
+  base::test::TaskEnvironment task_environment;
+  base::test::ScopedRunLoopTimeout timeout(FROM_HERE,
+                                            TestTimeouts::action_max_timeout());
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+  const auto root = temp.GetPath().Append(FILE_PATH_LITERAL("chosen"));
+  const auto other = temp.GetPath().Append(FILE_PATH_LITERAL("other"));
+  ASSERT_TRUE(base::CreateDirectory(root));
+  ASSERT_TRUE(base::CreateDirectory(other));
+  const auto identity = ReadNativeWorkspaceDirectoryIdentity(root);
+  const auto other_identity = ReadNativeWorkspaceDirectoryIdentity(other);
+  ASSERT_TRUE(identity);
+  ASSERT_TRUE(other_identity);
+  ASSERT_NE(identity, other_identity);
+
+  const NativeHostPrincipal principal{"integration-profile",
+                                     "integration-subject"};
+  auto native = LaunchNativeHarnessHost(
+      exe, temp.GetPath().Append(FILE_PATH_LITERAL("product.sqlite")),
+      base::Uuid::GenerateRandomV4(), principal, std::string(32, 'a'));
+  ASSERT_TRUE(native.process.IsValid());
+  base::ScopedClosureRunner cleanup(base::BindOnce(
+      [](base::Process* process) {
+        if (process->IsValid()) {
+          process->Terminate(1, true);
+        }
+      },
+      &native.process));
+  base::test::TestFuture<std::string> ready;
+  base::test::TestFuture<base::DictValue, base::ScopedClosureRunner> reply;
+  native.channel->Start(native.process.Duplicate(), ready.GetCallback(),
+                        base::DoNothing(), reply.GetRepeatingCallback());
+  ASSERT_TRUE(ready.Wait());
+  const std::string epoch = ready.Get();
+  ASSERT_TRUE(base::Uuid::ParseLowercase(epoch).is_valid());
+  ASSERT_TRUE(native.channel->WorkspaceReady());
+  const auto binding = [&] {
+    return base::DictValue()
+        .Set("hostEpoch", epoch)
+        .Set("profileBinding", base::DictValue()
+                                   .Set("profileId", principal.profile_id)
+                                   .Set("subjectId", principal.subject_id));
+  };
+  const auto grant = [&](int revision, const std::string& proof) {
+    return binding()
+        .Set("revision", revision)
+        .Set("root", root.AsUTF8Unsafe())
+        .Set("directoryIdentity", proof);
+  };
+  ASSERT_TRUE(native.channel->RequestWorkspace("browser:workspace:grant", false,
+                                               grant(1, *identity)));
+  ASSERT_TRUE(reply.Wait());
+  auto granted = std::get<0>(reply.Take());
+  ASSERT_TRUE(granted.FindString("id"));
+  EXPECT_EQ(*granted.FindString("id"), "browser:workspace:grant");
+  const auto* result = granted.FindDict("result");
+  ASSERT_TRUE(result);
+  ASSERT_TRUE(result->FindString("hostEpoch"));
+  EXPECT_EQ(*result->FindString("hostEpoch"), epoch);
+  EXPECT_EQ(result->FindInt("revision"), 1);
+  const auto* id = result->FindString("workspaceId");
+  ASSERT_TRUE(id && base::Uuid::ParseLowercase(*id).is_valid());
+
+  ASSERT_TRUE(native.channel->RequestWorkspace(
+      "browser:workspace:wrong-proof", false, grant(2, *other_identity)));
+  ASSERT_TRUE(reply.Wait());
+  EXPECT_TRUE(std::get<0>(reply.Take()).FindDict("error"));
+  ASSERT_TRUE(native.channel->RequestWorkspace(
+      "browser:workspace:revoke", true, binding().Set("workspaceId", *id)));
+  ASSERT_TRUE(reply.Wait());
+  auto revoked = std::get<0>(reply.Take());
+  ASSERT_TRUE(revoked.FindDict("result"));
+  EXPECT_EQ(revoked.FindDict("result")->FindBool("revoked"), true);
+
+  native.channel->CloseInput();
+  int exit_code = -1;
+  ASSERT_TRUE(native.process.WaitForExitWithTimeout(
+      TestTimeouts::action_max_timeout(), &exit_code));
+  EXPECT_EQ(0, exit_code);
+  EXPECT_TRUE(native.channel->WaitForDrain());
+  native.process.Close();
+}
+
+INSTANTIATE_TEST_SUITE_P(LaunchModes,
+                         NativeHostLauncherTest,
+                         testing::Bool());
+#endif
+
+}  // namespace
+}  // namespace browseros

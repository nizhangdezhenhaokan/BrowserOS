diff --git a/chrome/browser/browseros/collection/collection_service_process_unittest.cc b/chrome/browser/browseros/collection/collection_service_process_unittest.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/collection/collection_service_process_unittest.cc
@@ -0,0 +1,297 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/collection/collection_service_process.h"
+
+#include <windows.h>
+#include <winsock2.h>
+
+#include <array>
+
+#include "base/base_paths.h"
+#include "base/files/file_util.h"
+#include "base/files/scoped_temp_dir.h"
+#include "base/json/json_reader.h"
+#include "base/json/json_writer.h"
+#include "base/path_service.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/test/task_environment.h"
+#include "base/threading/platform_thread.h"
+#include "net/base/winsock_init.h"
+#include "testing/gtest/include/gtest/gtest.h"
+
+namespace browseros {
+namespace {
+
+base::DictValue ValidHealth() {
+  base::DictValue payload;
+  payload.Set("service", "unified-data-service");
+  payload.Set("protocol_version", "1");
+  payload.Set("port", kCollectionServicePort);
+  payload.Set("status", "ok");
+  base::DictValue queues;
+  for (auto name : kCollectionQueueNames) {
+    base::DictValue queue;
+    queue.Set("accepting_requests", true);
+    queues.Set(name, std::move(queue));
+  }
+  payload.Set("queues", std::move(queues));
+  return payload;
+}
+
+CollectionHealth Parse(const base::DictValue& payload) {
+  return ParseCollectionHealth(*base::WriteJson(payload));
+}
+
+TEST(CollectionHealthTest, RequiresIdentityVersionAndPort) {
+  EXPECT_TRUE(Parse(ValidHealth()).ready);
+  for (const auto* key : {"service", "protocol_version", "port"}) {
+    auto payload = ValidHealth();
+    payload.Remove(key);
+    EXPECT_FALSE(Parse(payload).identity_matches);
+    payload.Set(key, "other");
+    EXPECT_FALSE(Parse(payload).identity_matches);
+  }
+  EXPECT_FALSE(ParseCollectionHealth("not json").ready);
+  EXPECT_FALSE(ParseCollectionHealth("[]").identity_matches);
+}
+
+TEST(CollectionHealthTest, EveryNamedQueueMustAcceptBooleanTrue) {
+  for (auto name : kCollectionQueueNames) {
+    auto payload = ValidHealth();
+    payload.FindDict("queues")->Remove(name);
+    EXPECT_TRUE(Parse(payload).identity_matches);
+    EXPECT_FALSE(Parse(payload).ready);
+    base::DictValue queue;
+    queue.Set("accepting_requests", "true");
+    payload.FindDict("queues")->Set(name, std::move(queue));
+    EXPECT_FALSE(Parse(payload).ready);
+    payload.FindDict("queues")->FindDict(name)->Set("accepting_requests",
+                                                    false);
+    EXPECT_FALSE(Parse(payload).ready);
+  }
+  auto payload = ValidHealth();
+  for (auto state : {"starting", "stopping"}) {
+    payload.Set("status", state);
+    EXPECT_FALSE(Parse(payload).ready);
+  }
+}
+
+TEST(CollectionProcessTest, MissingBundleFailsWithoutCrashingOrRetrying) {
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+  CollectionServiceProcess process(temp.GetPath().AppendASCII("browser.exe"),
+                                   temp.GetPath().AppendASCII("user data"));
+  auto status = process.Poll();
+  EXPECT_EQ(*status.FindString("state"), "failed");
+  EXPECT_EQ(status.FindInt("pid"), 0);
+  EXPECT_EQ(status.FindInt("restarts"), 0);
+  EXPECT_EQ(*process.Poll().FindString("state"), "failed");
+}
+
+TEST(CollectionProcessTest, ForeignBoundPortRemainsUntouched) {
+  net::EnsureWinsockInit();
+  SOCKET socket = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
+  ASSERT_NE(socket, INVALID_SOCKET);
+  sockaddr_in address = {};
+  address.sin_family = AF_INET;
+  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
+  address.sin_port = htons(kCollectionServicePort);
+  if (::bind(socket, reinterpret_cast<sockaddr*>(&address), sizeof(address))) {
+    ::closesocket(socket);
+    GTEST_SKIP() << "Collection port is already occupied";
+  }
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+  {
+    CollectionServiceProcess process(temp.GetPath().AppendASCII("browser.exe"),
+                                     temp.GetPath().AppendASCII("user"));
+    auto status = process.Poll();
+    EXPECT_EQ(*status.FindString("state"), "port_conflict");
+    EXPECT_EQ(status.FindInt("pid"), 0);
+  }
+  EXPECT_EQ(::listen(socket, 1), 0);
+  ::closesocket(socket);
+}
+
+TEST(CollectionProcessTest, ExitsExhaustThreeRestartsAndLeaveNoChild) {
+  base::test::TaskEnvironment tasks(
+      base::test::TaskEnvironment::TimeSource::MOCK_TIME);
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+  const auto runtime = temp.GetPath().AppendASCII("python_runtime");
+  const auto service = temp.GetPath().AppendASCII("CollectionService");
+  ASSERT_TRUE(base::CreateDirectory(runtime));
+  ASSERT_TRUE(base::CreateDirectory(service));
+  std::array<wchar_t, MAX_PATH> system_dir;
+  ASSERT_TRUE(::GetSystemDirectoryW(system_dir.data(), system_dir.size()));
+  // A harmless command interpreter with stdin=NUL exits on the Python argv.
+  ASSERT_TRUE(
+      base::CopyFile(base::FilePath(system_dir.data()).AppendASCII("cmd.exe"),
+                     runtime.AppendASCII("python.exe")));
+  ASSERT_TRUE(base::WriteFile(service.AppendASCII("launcher.py"), "# empty\n"));
+  CollectionServiceProcess process(temp.GetPath().AppendASCII("browser.exe"),
+                                   temp.GetPath().AppendASCII("user data"));
+  for (int attempt = 0; attempt <= kCollectionServiceMaxRestarts; ++attempt) {
+    auto status = process.Poll();
+    ASSERT_EQ(*status.FindString("state"), "starting")
+        << *status.FindString("error");
+    auto child = base::Process::Open(*status.FindInt("pid"));
+    ASSERT_TRUE(child.IsValid());
+    ASSERT_TRUE(child.WaitForExitWithTimeout(base::Seconds(5), nullptr));
+    status = process.Poll();
+    EXPECT_EQ(*status.FindString("state"),
+              attempt < kCollectionServiceMaxRestarts ? "retrying" : "failed");
+    EXPECT_EQ(status.FindInt("pid"), 0);
+    tasks.FastForwardBy(base::Seconds(16));
+  }
+  auto status = process.Poll();
+  EXPECT_EQ(*status.FindString("state"), "failed");
+  EXPECT_EQ(status.FindInt("restarts"), kCollectionServiceMaxRestarts);
+}
+
+TEST(CollectionProcessTest,
+     HealthAndShutdownUseOnlyOwnedProcessAndReapDescendants) {
+  base::test::TaskEnvironment tasks(
+      base::test::TaskEnvironment::TimeSource::MOCK_TIME);
+  base::ScopedTempDir temp;
+  ASSERT_TRUE(temp.CreateUniqueTempDir());
+  base::FilePath executable;
+  ASSERT_TRUE(base::PathService::Get(base::FILE_EXE, &executable));
+  const auto python = executable.DirName()
+                          .AppendASCII("python_runtime")
+                          .AppendASCII("python.exe");
+  if (!base::PathExists(python)) {
+    GTEST_SKIP()
+        << "Build python_runtime to run the isolated HTTP/process fixture";
+  }
+  const auto service = temp.GetPath().AppendASCII("fake service");
+  ASSERT_TRUE(base::CreateDirectory(service));
+  ASSERT_TRUE(base::WriteFile(service.AppendASCII("health.json"),
+                              *base::WriteJson(ValidHealth())));
+  ASSERT_TRUE(base::WriteFile(service.AppendASCII("launcher.py"), R"PY(
+import argparse, http.server, json, os, pathlib, subprocess, sys, threading
+root = pathlib.Path(__file__).parent
+parser = argparse.ArgumentParser()
+parser.add_argument('--browser-executable-path', required=True)
+args = parser.parse_args()
+(root / 'arguments.json').write_text(json.dumps(vars(args)))
+child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(120)'])
+(root / 'child.pid').write_text(str(child.pid))
+class Handler(http.server.BaseHTTPRequestHandler):
+    def log_message(self, *args): pass
+    def do_GET(self):
+        assert self.path == '/health'
+        with (root / 'health_requests.txt').open('ab') as requests:
+            requests.write(b'health\n')
+        payload = (root / 'health.json').read_bytes()
+        self.send_response(200)
+        self.send_header('Content-Length', str(len(payload)))
+        self.end_headers()
+        self.wfile.write(payload)
+    def do_POST(self):
+        assert self.path == '/shutdown?force=true'
+        (root / 'shutdown.txt').write_text(self.path)
+        self.send_response(202)
+        self.send_header('Content-Length', '0')
+        self.end_headers()
+        threading.Thread(target=self.server.shutdown).start()
+http.server.HTTPServer(('127.0.0.1', 27084), Handler).serve_forever()
+)PY"));
+  base::Process child;
+  base::Process descendant;
+  {
+    CollectionServiceProcess process(
+        executable, temp.GetPath().AppendASCII("user data"), python, service);
+    auto status = process.Poll();
+    if (*status.FindString("state") == "port_conflict") {
+      GTEST_SKIP() << "Collection port is already occupied";
+    }
+    const auto deadline = base::TimeTicks::Now() + base::Seconds(10);
+    while (*status.FindString("state") == "starting" &&
+           base::TimeTicks::Now() < deadline) {
+      base::PlatformThread::Sleep(base::Milliseconds(20));
+      tasks.FastForwardBy(base::Milliseconds(20));
+      status = process.Poll();
+    }
+    ASSERT_EQ(*status.FindString("state"), "ready")
+        << *status.FindString("error");
+    child = base::Process::Open(*status.FindInt("pid"));
+    ASSERT_TRUE(child.IsValid());
+    std::string pid;
+    ASSERT_TRUE(base::ReadFileToString(service.AppendASCII("child.pid"), &pid));
+    unsigned child_pid = 0;
+    ASSERT_TRUE(base::StringToUint(pid, &child_pid));
+    descendant = base::Process::Open(child_pid);
+    ASSERT_TRUE(descendant.IsValid());
+    std::string arguments;
+    ASSERT_TRUE(base::ReadFileToString(service.AppendASCII("arguments.json"),
+                                       &arguments));
+    auto parsed = base::JSONReader::ReadDict(arguments, base::JSON_PARSE_RFC);
+    ASSERT_TRUE(parsed);
+    EXPECT_EQ(*parsed->FindString("browser_executable_path"),
+              executable.AsUTF8Unsafe());
+    auto incomplete = ValidHealth();
+    incomplete.FindDict("queues")->Remove(kCollectionQueueNames[0]);
+    ASSERT_TRUE(base::WriteFile(service.AppendASCII("health.json"),
+                                *base::WriteJson(incomplete)));
+    auto requests = [&] {
+      std::string log;
+      EXPECT_TRUE(base::ReadFileToString(
+          service.AppendASCII("health_requests.txt"), &log));
+      return log;
+    };
+    EXPECT_EQ(requests(), "health\n");
+    EXPECT_EQ(*process.Poll().FindString("state"), "ready");
+    tasks.FastForwardBy(base::Minutes(10) - base::Seconds(2));
+    EXPECT_EQ(*process.Poll().FindString("state"), "ready");
+    EXPECT_EQ(requests(), "health\n");
+    tasks.FastForwardBy(base::Seconds(2));
+    status = process.Poll();
+    EXPECT_EQ(*status.FindString("state"), "unhealthy");
+    EXPECT_EQ(status.FindInt("restarts"), 0);
+    EXPECT_EQ(requests(), "health\nhealth\n");
+    // The ten-minute healthy interval must not consume the recovery window.
+    tasks.FastForwardBy(base::Seconds(29));
+    status = process.Poll();
+    EXPECT_EQ(*status.FindString("state"), "unhealthy");
+    EXPECT_EQ(status.FindInt("restarts"), 0);
+    ASSERT_TRUE(base::WriteFile(service.AppendASCII("health.json"),
+                                *base::WriteJson(ValidHealth())));
+    tasks.FastForwardBy(base::Seconds(1));
+    EXPECT_EQ(*process.Poll().FindString("state"), "ready");
+    EXPECT_EQ(requests(), "health\nhealth\nhealth\nhealth\n");
+    EXPECT_EQ(*process.Poll().FindString("state"), "ready");
+    EXPECT_EQ(requests(), "health\nhealth\nhealth\nhealth\n");
+  }
+  EXPECT_TRUE(base::PathExists(service.AppendASCII("shutdown.txt")));
+  EXPECT_TRUE(child.WaitForExitWithTimeout(base::Seconds(2), nullptr));
+  EXPECT_TRUE(descendant.WaitForExitWithTimeout(base::Seconds(2), nullptr));
+
+  // A ready process that exits must be detected before another health check
+  // is due, rather than waiting for the ten-minute interval.
+  {
+    CollectionServiceProcess process(
+        executable, temp.GetPath().AppendASCII("user data"), python, service);
+    auto status = process.Poll();
+    const auto deadline = base::TimeTicks::Now() + base::Seconds(10);
+    while (*status.FindString("state") == "starting" &&
+           base::TimeTicks::Now() < deadline) {
+      base::PlatformThread::Sleep(base::Milliseconds(20));
+      tasks.FastForwardBy(base::Milliseconds(20));
+      status = process.Poll();
+    }
+    ASSERT_EQ(*status.FindString("state"), "ready");
+    child = base::Process::Open(*status.FindInt("pid"));
+    ASSERT_TRUE(child.IsValid());
+    ASSERT_TRUE(child.Terminate(7, true));
+    status = process.Poll();
+    EXPECT_EQ(*status.FindString("state"), "retrying");
+    EXPECT_EQ(status.FindInt("restarts"), 1);
+    EXPECT_EQ(status.FindInt("pid"), 0);
+  }
+}
+
+}  // namespace
+}  // namespace browseros

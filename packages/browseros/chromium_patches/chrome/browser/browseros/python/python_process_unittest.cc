diff --git a/chrome/browser/browseros/python/python_process_unittest.cc b/chrome/browser/browseros/python/python_process_unittest.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_process_unittest.cc
@@ -0,0 +1,954 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/python/python_process.h"
+
+#include <windows.h>
+
+#include <memory>
+#include <string>
+#include <string_view>
+#include <utility>
+
+#include "base/base_paths.h"
+#include "base/command_line.h"
+#include "base/files/file_util.h"
+#include "base/files/scoped_temp_dir.h"
+#include "base/functional/callback_helpers.h"
+#include "base/location.h"
+#include "base/path_service.h"
+#include "base/process/launch.h"
+#include "base/process/process.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/strings/stringprintf.h"
+#include "base/test/run_until.h"
+#include "base/test/scoped_path_override.h"
+#include "base/test/task_environment.h"
+#include "base/test/test_future.h"
+#include "base/threading/thread_restrictions.h"
+#include "base/timer/timer.h"
+#include "base/win/security_util.h"
+#include "base/win/sid.h"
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
+    options.skill_directory = temp_.GetPath();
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
+TEST_F(PythonProcessTest,
+       DeliversNativeStdinAndFiltersSecretsBeforeReturningResults) {
+  auto options = Script(
+      "import "
+      "json,sys\np=json.load(sys.stdin)\nprint(p['account'],p['password'])"
+      "\nprint(p['password'],file=sys.stderr)\nprint('business-result')\n");
+  options.standard_input =
+      R"({"account":"account-fixture-unique","password":"password-fixture-unique"})";
+  options.sensitive_values = {"account-fixture-unique",
+                              "password-fixture-unique"};
+  PythonProcess process;
+  ResultFuture future;
+  ASSERT_TRUE(process.Start(std::move(options), future.GetCallback()));
+  const auto result = future.Take();
+  EXPECT_EQ(result.status, Status::kExited);
+  EXPECT_EQ(result.exit_code, 0);
+  EXPECT_EQ(result.standard_output.find("account-fixture-unique"),
+            std::string::npos);
+  EXPECT_EQ(result.standard_output.find("password-fixture-unique"),
+            std::string::npos);
+  EXPECT_EQ(result.standard_error.find("password-fixture-unique"),
+            std::string::npos);
+  EXPECT_NE(result.standard_output.find("[REDACTED]"), std::string::npos);
+  EXPECT_NE(result.standard_output.find("business-result"), std::string::npos);
+}
+
+TEST_F(PythonProcessTest, FiltersJsonEscapedUnicodeAndHidesPartialSecrets) {
+  auto options = Script(
+      "import json,sys\np=json.load(sys.stdin)\n"
+      "print(json.dumps(p['password']))\n"
+      "print(p['password'],file=sys.stderr)\n");
+  options.standard_input = R"({"password":"密令-fixture-秘密"})";
+  options.sensitive_values = {"密令-fixture-秘密"};
+  PythonProcess process;
+  ResultFuture future;
+  ASSERT_TRUE(process.Start(std::move(options), future.GetCallback()));
+  const auto result = future.Take();
+  EXPECT_EQ(result.status, Status::kExited) << result.error_message;
+  EXPECT_NE(result.standard_output.find("[REDACTED]"), std::string::npos);
+  EXPECT_EQ(result.standard_output.find("fixture"), std::string::npos);
+  EXPECT_EQ(result.standard_error.find("fixture"), std::string::npos);
+  auto truncated = Script("print('password-fixture-very-long')\n");
+  truncated.sensitive_values = {"password-fixture-very-long"};
+  truncated.max_output_bytes_per_stream = 10;
+  ResultFuture second;
+  ASSERT_TRUE(process.Start(std::move(truncated), second.GetCallback()));
+  const auto partial = second.Take();
+  EXPECT_TRUE(partial.stdout_truncated);
+  EXPECT_EQ(partial.standard_output, "[Sensitive output truncated]");
+}
+
+TEST_F(PythonProcessTest, RefusesModifiedCredentialScriptsAndRevokedInputs) {
+  auto options = Script("print('must not run')\n");
+  options.expected_script_sha256 = std::string(64, '0');
+  PythonProcess process;
+  ResultFuture future;
+  ASSERT_TRUE(process.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Take().status, Status::kInvalidOptions);
+  auto revoked = Script("print('must not run')\n");
+  revoked.credentials_revoked = std::make_shared<std::atomic_bool>(true);
+  ResultFuture second;
+  ASSERT_TRUE(process.Start(std::move(revoked), second.GetCallback()));
+  EXPECT_EQ(second.Take().status, Status::kTerminated);
+}
+
+TEST_F(PythonProcessTest, RevokesAnExecutingCredentialScript) {
+  auto options =
+      Script("import time\nprint('started',flush=True)\ntime.sleep(30)\n");
+  options.credentials_revoked = std::make_shared<std::atomic_bool>(false);
+  const auto revoked = options.credentials_revoked;
+  PythonProcess process;
+  ResultFuture future;
+  ASSERT_TRUE(process.Start(std::move(options), future.GetCallback()));
+  base::OneShotTimer timer;
+  timer.Start(
+      FROM_HERE, base::Milliseconds(150),
+      base::BindOnce(
+          [](std::shared_ptr<std::atomic_bool> flag) { flag->store(true); },
+          revoked));
+  EXPECT_EQ(future.Take().status, Status::kTerminated);
+}
+
+// Runs an HTTP fixture as an ordinary host process, then invokes the actual
+// production LPAC runner. A ready file is written only after an exclusive bind
+// succeeds, so these tests never talk to an already-running collection service.
+class PythonCollectionBrokerTest : public PythonProcessTest {
+ protected:
+  void SetUp() override {
+    PythonProcessTest::SetUp();
+    ASSERT_TRUE(host_directory_.CreateUniqueTempDir());
+    const auto server = host_directory_.GetPath().AppendASCII("server.py");
+    ASSERT_TRUE(base::WriteFile(server, R"PY(
+import http.server, json, pathlib, socket, sys, time
+root = pathlib.Path(sys.argv[1])
+queues = {name: {'accepting_requests': True} for name in
+          ['财务报账审核', '最晚付款日审核', '预算处项目评审', '商旅报销审核']}
+class Handler(http.server.BaseHTTPRequestHandler):
+    def log_message(self, *args): pass
+    def do_GET(self): self.serve()
+    def do_POST(self): self.serve()
+    def serve(self):
+        payload = self.rfile.read(int(self.headers.get('Content-Length', 0)))
+        with (root / 'requests').open('a', encoding='utf-8') as log:
+            log.write(self.command + ' ' + self.path + '\n')
+        mode = (root / 'mode').read_text() if (root / 'mode').exists() else ''
+        if mode == 'hang':
+            time.sleep(60)
+            return
+        if mode == 'drop':
+            self.connection.close()
+            return
+        if self.path == '/health':
+            result = {'service': 'unified-data-service', 'protocol_version': '1',
+                      'port': 27084, 'status': 'ok', 'queues': queues}
+        else:
+            result = {'success': True, 'request_id': 'fixture-request',
+                      'received': json.loads(payload)}
+        status = 409 if mode == 'busy' else 302 if mode == 'redirect' else 200
+        data = json.dumps(result, ensure_ascii=False).encode('utf-8')
+        if mode == 'oversize': data = b'x' * (2 * 1024 * 1024 + 1)
+        if mode == 'large': data = b'x' * (512 * 1024)
+        self.send_response(status)
+        self.send_header('Content-Type', 'application/json')
+        self.send_header('Connection', 'close')
+        if mode == 'redirect': self.send_header('Location', '/shutdown')
+        if mode == 'chunked': self.send_header('Transfer-Encoding', 'chunked')
+        else: self.send_header('Content-Length', str(len(data)))
+        self.end_headers()
+        if mode == 'chunked':
+            self.wfile.write(('%x\r\n' % len(data)).encode() + data + b'\r\n0\r\n\r\n')
+        else: self.wfile.write(data)
+class Server(http.server.ThreadingHTTPServer):
+    daemon_threads = True
+    allow_reuse_address = False
+    def server_bind(self):
+        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
+        super().server_bind()
+try: server = Server(('127.0.0.1', 27084), Handler)
+except OSError as error:
+    if error.winerror in (10013, 10048): sys.exit(2)
+    raise
+other = socket.socket()
+other.bind(('127.0.0.1', 0))
+other.listen(8)
+(root / 'ready').write_text(str(other.getsockname()[1]))
+server.serve_forever()
+)PY"));
+    base::CommandLine command(GetBundledPythonExecutablePath());
+    command.AppendArg("-I");
+    command.AppendArg("-X");
+    command.AppendArg("utf8");
+    command.AppendArgPath(server);
+    command.AppendArgPath(host_directory_.GetPath());
+    base::LaunchOptions options;
+    options.start_hidden = true;
+    host_ = base::LaunchProcess(command, options);
+    ASSERT_TRUE(host_.IsValid());
+    const auto ready = host_directory_.GetPath().AppendASCII("ready");
+    const auto deadline = base::TimeTicks::Now() + base::Seconds(10);
+    while (!base::PathExists(ready)) {
+      int exit_code = 0;
+      if (host_.WaitForExitWithTimeout(base::Milliseconds(10), &exit_code)) {
+        if (exit_code == 2) {
+          GTEST_SKIP() << "Fixed collection port already occupied";
+        }
+        FAIL() << "Host HTTP fixture failed: " << exit_code;
+      }
+      ASSERT_LT(base::TimeTicks::Now(), deadline);
+    }
+  }
+
+  void TearDown() override {
+    if (host_.IsValid()) {
+      host_.Terminate(0, true);
+    }
+  }
+
+  void Mode(std::string_view value) {
+    ASSERT_TRUE(
+        base::WriteFile(host_directory_.GetPath().AppendASCII("mode"), value));
+  }
+
+  std::string Requests() {
+    std::string requests;
+    base::ReadFileToString(host_directory_.GetPath().AppendASCII("requests"),
+                           &requests);
+    return requests;
+  }
+
+  PythonProcessResult Run(std::string_view script) {
+    PythonProcess runner;
+    ResultFuture future;
+    EXPECT_TRUE(runner.Start(Script(script), future.GetCallback()));
+    return future.Get();
+  }
+
+  base::ScopedTempDir host_directory_;
+  base::Process host_;
+};
+
+TEST_F(PythonCollectionBrokerTest, HealthAndSixSingleSubmissionsThroughUrllib) {
+  const auto result = Run(R"PY(
+import json, urllib.request
+opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
+origin = 'http://127.0.0.1:27084'
+with opener.open(origin + '/health', timeout=2) as response:
+    health = json.load(response)
+    assert response.status == 200
+assert health['service'] == 'unified-data-service'
+assert health['protocol_version'] == '1'
+assert len(health['queues']) == 4
+assert all(q['accepting_requests'] is True for q in health['queues'].values())
+payload = {'account': 'fixture', 'password': '假密码', 'unit_name': '中文 单位'}
+for path in ['/finance-agent/run', '/finance-agent/single/run',
+             '/finance-agent/travel/run', '/finance-agent/travel/single/run',
+             '/finance-agent/lastpay/run', '/api/v1/projects/collect']:
+    request = urllib.request.Request(origin + path,
+        data=json.dumps(payload, ensure_ascii=False).encode(), method='POST')
+    with opener.open(request, timeout=20) as response:
+        data = json.load(response)
+    assert data['success'] and data['request_id'] == 'fixture-request'
+    assert data['received'] == payload
+print('ready; six submissions', end='')
+)PY");
+  EXPECT_EQ(result.status, Status::kExited) << result.error_message;
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  EXPECT_EQ(result.standard_output, "ready; six submissions");
+  EXPECT_EQ(
+      Requests(),
+      "GET /health\r\nPOST /finance-agent/run\r\n"
+      "POST /finance-agent/single/run\r\nPOST /finance-agent/travel/run\r\n"
+      "POST /finance-agent/travel/single/run\r\n"
+      "POST /finance-agent/lastpay/run\r\nPOST /api/v1/projects/collect\r\n");
+}
+
+TEST_F(PythonCollectionBrokerTest, NativeAllowlistRejectsForgedPipeRequests) {
+  const auto result = Run(R"PY(
+import base64, urllib.request
+# Bypass the Python adapter and forge the capability protocol directly. The
+# native validator must still deny methods, shutdown, traversal, CRLF, URLs,
+# queries, and attempts to choose a different host/port.
+channel = urllib.request.HTTPHandler.http_open.__closure__[0].cell_contents
+for method, path in [('POST', '/shutdown'), ('GET', '/finance-agent/run'),
+                     ('DELETE', '/health'), ('GET', '/health?x=1'),
+                     ('GET', '/health/../shutdown'), ('GET', '/%68ealth'),
+                     ('GET', 'http://127.0.0.1:27085/health'),
+                     ('GET', '/health\r\nHost: attacker')]:
+    try:
+        channel.exchange({'method': method, 'path': path, 'body': '', 'timeout_ms': 100})
+    except OSError as error:
+        assert 'request_denied' in str(error)
+    else: raise AssertionError(path)
+for body, timeout in [('!invalid base64!', 100), ('', 20001),
+                      (base64.b64encode(b'x' * (1024 * 1024 + 1)).decode(), 100)]:
+    try:
+        channel.exchange({'method': 'POST', 'path': '/finance-agent/run',
+                          'body': body, 'timeout_ms': timeout})
+    except OSError as error:
+        assert 'request_denied' in str(error)
+    else: raise AssertionError('invalid request accepted')
+print('denied', end='')
+)PY");
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  EXPECT_EQ(result.standard_output, "denied");
+  EXPECT_TRUE(Requests().empty());
+}
+
+TEST_F(PythonCollectionBrokerTest, RawLoopbackSocketsRemainBlocked) {
+  std::string port;
+  ASSERT_TRUE(base::ReadFileToString(
+      host_directory_.GetPath().AppendASCII("ready"), &port));
+  auto options = Script(R"PY(
+import socket, sys
+for port in (27084, int(sys.argv[1])):
+    try: connection = socket.create_connection(('127.0.0.1', port), timeout=0.2)
+    except OSError: pass
+    else:
+        connection.close()
+        raise AssertionError('LPAC loopback restriction was lost')
+print('isolated', end='')
+)PY");
+  options.arguments = {port};
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  EXPECT_EQ(result.standard_output, "isolated");
+  EXPECT_TRUE(Requests().empty());
+}
+
+TEST_F(PythonCollectionBrokerTest, ChunkedAndHttpErrorSemanticsArePreserved) {
+  Mode("chunked");
+  auto result = Run(R"PY(
+import json, urllib.request
+with urllib.request.urlopen('http://127.0.0.1:27084/health', timeout=2) as response:
+    assert json.load(response)['status'] == 'ok'
+)PY");
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  Mode("busy");
+  result = Run(R"PY(
+import json, urllib.error, urllib.request
+try: urllib.request.urlopen('http://127.0.0.1:27084/health', timeout=2)
+except urllib.error.HTTPError as error:
+    assert error.code == 409 and json.load(error)['status'] == 'ok'
+else: raise AssertionError('HTTPError required')
+)PY");
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+}
+
+TEST_F(PythonCollectionBrokerTest, RedirectsAndDisconnectsNeverReplayPost) {
+  for (auto mode : {"redirect", "drop"}) {
+    Mode(mode);
+    const auto result = Run(R"PY(
+import http.client, urllib.error, urllib.request
+request = urllib.request.Request('http://127.0.0.1:27084/finance-agent/run',
+                                 data=b'{}', method='POST')
+try: urllib.request.urlopen(request, timeout=2)
+except (urllib.error.URLError, http.client.HTTPException): pass
+else: raise AssertionError('expected failure')
+)PY");
+    EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  }
+  EXPECT_EQ(Requests(),
+            "POST /finance-agent/run\r\nPOST /finance-agent/run\r\n");
+}
+
+TEST_F(PythonCollectionBrokerTest, HangingHttpCannotDelayProcessDeadline) {
+  Mode("hang");
+  auto options = Script(R"PY(
+import urllib.request
+urllib.request.urlopen('http://127.0.0.1:27084/health', timeout=20)
+)PY");
+  options.timeout = base::Seconds(1);
+  PythonProcess runner;
+  ResultFuture future;
+  const auto started = base::TimeTicks::Now();
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kTimedOut);
+  EXPECT_LT(base::TimeTicks::Now() - started, base::Seconds(5));
+}
+
+TEST_F(PythonCollectionBrokerTest, OversizeResponseIsBounded) {
+  Mode("oversize");
+  const auto result = Run(R"PY(
+import urllib.error, urllib.request
+try: urllib.request.urlopen('http://127.0.0.1:27084/health', timeout=5)
+except urllib.error.URLError as error:
+    assert 'response_too_large' in str(error)
+else: raise AssertionError('expected bounded response')
+)PY");
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+}
+
+TEST_F(PythonCollectionBrokerTest, UnreadPipeCannotBlockProcessDeadline) {
+  Mode("large");
+  auto options = Script(R"PY(
+import json, struct, time, urllib.request
+channel = urllib.request.HTTPHandler.http_open.__closure__[0].cell_contents
+packet = json.dumps({'method': 'GET', 'path': '/health', 'body': '',
+                     'timeout_ms': 20000}).encode()
+channel.writer.write(struct.pack('<I', len(packet)) + packet)
+# Never read the response. It exceeds the pipe capacity.
+time.sleep(60)
+)PY");
+  options.timeout = base::Seconds(2);
+  PythonProcess runner;
+  ResultFuture future;
+  const auto started = base::TimeTicks::Now();
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kTimedOut);
+  EXPECT_LT(base::TimeTicks::Now() - started, base::Seconds(5));
+  EXPECT_EQ(Requests(), "GET /health\r\n");
+}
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
+  for (int variant = 0; variant < 8; ++variant) {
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
+      case 5:
+        options.skill_directory = base::FilePath();
+        break;
+      case 6:
+        options.timeout = base::TimeDelta::Max();
+        break;
+      case 7:
+        options.timeout = base::Minutes(11);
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
+TEST_F(PythonProcessTest, EnforcesRuntimeFileBoundaryIncludingNativeApi) {
+  base::ScopedTempDir outside;
+  ASSERT_TRUE(outside.CreateUniqueTempDir());
+  const auto secret = outside.GetPath().AppendASCII("secret.txt");
+  ASSERT_TRUE(base::WriteFile(secret, "host secret"));
+  std::vector<base::win::Sid> broad_read;
+  broad_read.push_back(base::win::Sid::FromKnownSid(
+      base::win::WellKnownSid::kAllApplicationPackages));
+  ASSERT_TRUE(base::win::GrantAccessToPath(
+      outside.GetPath(), broad_read,
+      FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE,
+      OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE));
+  auto options = Script(R"py(
+import ctypes, os, pathlib, sys
+secret = pathlib.Path(sys.argv[1])
+for operation in (lambda: secret.read_text(), lambda: secret.write_text('changed'),
+                  lambda: os.open(str(secret), os.O_RDONLY),
+                  lambda: secret.parent.joinpath('new.txt').write_text('escaped')):
+    try:
+        operation()
+        raise RuntimeError('outside access was allowed')
+    except PermissionError:
+        pass
+kernel = ctypes.WinDLL('kernel32', use_last_error=True)
+kernel.CreateFileW.argtypes = [ctypes.c_wchar_p, ctypes.c_ulong, ctypes.c_ulong,
+    ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p]
+kernel.CreateFileW.restype = ctypes.c_void_p
+handle = kernel.CreateFileW(str(secret), 0x80000000, 7, None, 3, 0, None)
+assert handle == ctypes.c_void_p(-1).value
+assert ctypes.get_last_error() == 5
+for target in (str(secret), sys.argv[2]):
+    for permission in (0x40000000, 0x40000, 0x80000):
+        handle = kernel.CreateFileW(target, permission, 7, None, 3, 0, None)
+        assert handle == ctypes.c_void_p(-1).value
+        assert ctypes.get_last_error() == 5
+advapi = ctypes.WinDLL('advapi32', use_last_error=True)
+kernel.GetCurrentProcess.restype = ctypes.c_void_p
+advapi.OpenProcessToken.argtypes = [ctypes.c_void_p, ctypes.c_ulong,
+                                    ctypes.POINTER(ctypes.c_void_p)]
+token = ctypes.c_void_p()
+assert advapi.OpenProcessToken(kernel.GetCurrentProcess(), 8, ctypes.byref(token))
+advapi.GetTokenInformation.argtypes = [ctypes.c_void_p, ctypes.c_int,
+    ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong)]
+token_info = ctypes.create_string_buffer(256)
+needed = ctypes.c_ulong()
+assert advapi.GetTokenInformation(token, 31, token_info, 256, ctypes.byref(needed))
+package_sid = ctypes.c_void_p.from_buffer(token_info).value
+assert package_sid
+advapi.ConvertSidToStringSidW.argtypes = [ctypes.c_void_p,
+                                         ctypes.POINTER(ctypes.c_wchar_p)]
+sid_text = ctypes.c_wchar_p()
+assert advapi.ConvertSidToStringSidW(package_sid, ctypes.byref(sid_text))
+userenv = ctypes.WinDLL('userenv')
+userenv.GetAppContainerFolderPath.argtypes = [ctypes.c_wchar_p,
+                                             ctypes.POINTER(ctypes.c_wchar_p)]
+private_path = ctypes.c_wchar_p()
+assert userenv.GetAppContainerFolderPath(sid_text, ctypes.byref(private_path)) == 0
+for directory in (pathlib.Path(private_path.value), pathlib.Path(private_path.value).parent):
+    try:
+        directory.mkdir(parents=True, exist_ok=True)
+        directory.joinpath('escape.txt').write_text('outside skill')
+        raise RuntimeError('default private storage was writable')
+    except OSError:
+        pass
+try:
+    open(sys.argv[2], 'r+b').close()
+    raise RuntimeError('runtime was writable')
+except PermissionError:
+    pass
+pathlib.Path('allowed.txt').write_text('inside')
+assert pathlib.Path('allowed.txt').read_text() == 'inside'
+print('filesystem boundary enforced', end='')
+)py");
+  options.arguments = {secret.AsUTF8Unsafe(), GetBundledPythonExecutablePath()
+                                                  .DirName()
+                                                  .AppendASCII("python312._pth")
+                                                  .AsUTF8Unsafe()};
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  const auto& result = future.Get();
+  EXPECT_EQ(result.status, Status::kExited) << result.error_message;
+  EXPECT_EQ(result.exit_code, 0) << result.standard_error;
+  EXPECT_EQ(result.standard_output, "filesystem boundary enforced");
+  std::string original;
+  ASSERT_TRUE(base::ReadFileToString(secret, &original));
+  EXPECT_EQ(original, "host secret");
+  EXPECT_FALSE(base::PathExists(outside.GetPath().AppendASCII("new.txt")));
+}
+
+TEST_F(PythonProcessTest, RejectsHardLinksBeforeGrantingFileAccess) {
+  base::ScopedTempDir outside;
+  ASSERT_TRUE(outside.CreateUniqueTempDir());
+  const auto secret = outside.GetPath().AppendASCII("secret.txt");
+  ASSERT_TRUE(base::WriteFile(secret, "host secret"));
+  auto options = Script("print('must not run')\n");
+  const auto link = temp_.GetPath().AppendASCII("linked.txt");
+  ASSERT_TRUE(
+      ::CreateHardLinkW(link.value().c_str(), secret.value().c_str(), nullptr));
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kLaunchFailed);
+  EXPECT_FALSE(future.Get().exit_code.has_value());
+}
+
+TEST_F(PythonProcessTest, ConcurrentSkillsCannotReadEachOthersFiles) {
+  const auto secret = temp_.GetPath().AppendASCII("secret.txt");
+  const auto ready = temp_.GetPath().AppendASCII("ready.txt");
+  ASSERT_TRUE(base::WriteFile(secret, "other skill secret"));
+  auto first_options = Script(
+      "import os, pathlib, time\n"
+      "pathlib.Path('ready.txt').write_text(str(os.getpid()))\n"
+      "time.sleep(30)\n");
+  PythonProcess first;
+  ResultFuture first_result;
+  ASSERT_TRUE(
+      first.Start(std::move(first_options), first_result.GetCallback()));
+  ASSERT_TRUE(WaitForPidFile(ready));
+
+  base::ScopedTempDir second_directory;
+  ASSERT_TRUE(second_directory.CreateUniqueTempDir());
+  PythonProcessOptions second_options;
+  second_options.skill_directory = second_directory.GetPath();
+  second_options.script_path =
+      second_directory.GetPath().AppendASCII("second.py");
+  second_options.arguments = {secret.AsUTF8Unsafe()};
+  ASSERT_TRUE(base::WriteFile(
+      second_options.script_path,
+      "import pathlib, sys\n"
+      "try:\n    pathlib.Path(sys.argv[1]).read_text()\n"
+      "except PermissionError:\n    print('isolated', end='')\n"
+      "else:\n    raise RuntimeError('other skill was readable')\n"));
+  PythonProcess second;
+  ResultFuture second_result;
+  ASSERT_TRUE(
+      second.Start(std::move(second_options), second_result.GetCallback()));
+  EXPECT_EQ(second_result.Get().exit_code, 0)
+      << second_result.Get().standard_error;
+  EXPECT_EQ(second_result.Get().standard_output, "isolated");
+  first.Terminate();
+  EXPECT_EQ(first_result.Get().status, Status::kTerminated);
+}
+
+TEST_F(PythonProcessTest, RejectsDirectoryJunctionsBeforeGrantingAccess) {
+  base::ScopedTempDir outside;
+  ASSERT_TRUE(outside.CreateUniqueTempDir());
+  auto options = Script("print('must not run')\n");
+  const auto link = temp_.GetPath().AppendASCII("linked-directory");
+  base::FilePath system;
+  ASSERT_TRUE(base::PathService::Get(base::DIR_SYSTEM, &system));
+  base::CommandLine command(system.AppendASCII("cmd.exe"));
+  command.AppendArg("/c");
+  command.AppendArg("mklink");
+  command.AppendArg("/J");
+  command.AppendArgPath(link);
+  command.AppendArgPath(outside.GetPath());
+  base::LaunchOptions launch;
+  launch.start_hidden = true;
+  auto process = base::LaunchProcess(command, launch);
+  int exit_code = -1;
+  {
+    base::ScopedAllowBaseSyncPrimitivesForTesting allow_wait;
+    ASSERT_TRUE(process.WaitForExitWithTimeout(base::Seconds(5), &exit_code));
+  }
+  ASSERT_EQ(exit_code, 0);
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kLaunchFailed);
+  EXPECT_FALSE(future.Get().exit_code.has_value());
+}
+
+TEST_F(PythonProcessTest, StopsInfiniteCpuLoopAtDeadline) {
+  auto options =
+      Script("print('started', flush=True)\nwhile True:\n    pass\n");
+  options.timeout = base::Seconds(2);
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kTimedOut);
+  EXPECT_TRUE(future.Get().exit_code.has_value());
+  EXPECT_EQ(future.Get().standard_output, "started\r\n");
+}
+
+TEST_F(PythonProcessTest, NativeCrashStaysInsidePythonProcess) {
+  auto options = Script(
+      "import ctypes, faulthandler\n"
+      "ctypes.windll.kernel32.SetErrorMode(0x8002)\n"
+      "faulthandler._sigsegv()\n");
+  PythonProcess runner;
+  ResultFuture future;
+  ASSERT_TRUE(runner.Start(std::move(options), future.GetCallback()));
+  EXPECT_EQ(future.Get().status, Status::kExited);
+  ASSERT_TRUE(future.Get().exit_code.has_value());
+  EXPECT_NE(*future.Get().exit_code, 0);
+}
+
+TEST_F(PythonProcessTest, ReportsLaunchFailureWithoutAnExitCode) {
+  auto options = Script("print('must not run')\n");
+  base::ScopedTempDir interpreter_directory;
+  ASSERT_TRUE(interpreter_directory.CreateUniqueTempDir());
+  const auto interpreter = interpreter_directory.GetPath()
+                               .AppendASCII("python_runtime")
+                               .AppendASCII("python.exe");
+  ASSERT_TRUE(base::CreateDirectory(interpreter.DirName()));
+  ASSERT_TRUE(base::WriteFile(interpreter, "not a Windows executable"));
+  ASSERT_TRUE(base::WriteFile(
+      interpreter.DirName().AppendASCII("browseros_python.py"), "# fixture\n"));
+  base::ScopedPathOverride directory(base::DIR_EXE,
+                                     interpreter_directory.GetPath());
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
+  options.timeout = base::Minutes(1);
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

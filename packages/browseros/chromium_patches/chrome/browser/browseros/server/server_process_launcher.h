diff --git a/chrome/browser/browseros/server/server_process_launcher.h b/chrome/browser/browseros/server/server_process_launcher.h
new file mode 100644
index 0000000000..fb36735d2b
--- /dev/null
+++ b/chrome/browser/browseros/server/server_process_launcher.h
@@ -0,0 +1,127 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_SERVER_SERVER_PROCESS_LAUNCHER_H_
+#define CHROME_BROWSER_BROWSEROS_SERVER_SERVER_PROCESS_LAUNCHER_H_
+
+#include "build/build_config.h"
+
+#if BUILDFLAG(IS_WIN)
+#include <atomic>
+#include <cstdint>
+#include <deque>
+#include <optional>
+#include <string>
+
+#include "base/functional/callback_forward.h"
+#include "base/functional/callback_helpers.h"
+#include "base/memory/ref_counted.h"
+#include "base/synchronization/lock.h"
+#include "base/synchronization/waitable_event.h"
+#include "base/uuid.h"
+#include "base/values.h"
+#include "base/win/scoped_handle.h"
+#endif
+
+#include "base/process/process.h"
+
+namespace base {
+class CommandLine;
+class FilePath;
+}  // namespace base
+
+namespace browseros {
+
+// Launches a managed server with platform-appropriate background semantics.
+base::Process LaunchServerProcess(const base::CommandLine& command_line);
+
+#if BUILDFLAG(IS_WIN)
+inline constexpr char kHarnessNativeHost[] = "harness-native-host";
+inline constexpr char kHarnessNativeBrowserGateway[] =
+    "harness-native-browser-gateway";
+
+// 只含可跨启动线程传递的主体值，Chromium Profile 实例留在 UI 序列。
+struct NativeHostPrincipal {
+  std::string profile_id;
+  std::string subject_id;
+
+  bool IsValid() const;
+};
+
+// ??????????????? Native Host ???
+std::optional<std::string> ReadNativeWorkspaceDirectoryIdentity(
+    const base::FilePath& path);
+
+// 父端仅由一个后台泵读写，Manager 按启动代次持有关闭和回收权。
+class NativeHostChannel : public base::RefCountedThreadSafe<NativeHostChannel> {
+ public:
+  using ReadyCallback = base::OnceCallback<void(std::string host_epoch)>;
+  using GatewayCallback =
+      base::RepeatingCallback<void(base::DictValue, base::ScopedClosureRunner)>;
+
+  NativeHostChannel(base::win::ScopedHandle input,
+                    base::win::ScopedHandle output,
+                    base::win::ScopedHandle error,
+                    const base::Uuid& browser_epoch,
+                    const base::Uuid& launch_id,
+                    std::optional<NativeHostPrincipal> principal);
+  void Start(base::Process process,
+             ReadyCallback ready,
+             base::OnceClosure exited,
+             GatewayCallback gateway = {},
+             bool offer_client_connection = false);
+  bool GatewayReady() const { return gateway_ready_.load(); }
+  bool ClientConnectionReady() const { return client_connection_ready_.load(); }
+  bool WorkspaceReady() const { return workspace_ready_.load(); }
+  bool SendGatewayFrame(base::DictValue message);
+  bool RequestClientConnection(const std::string& id,
+                               const std::string& extension_id);
+  bool RequestWorkspace(const std::string& id,
+                        bool revoke,
+                        base::DictValue params);
+  void CloseInput();
+  bool WaitForDrain();
+
+ private:
+  friend class base::RefCountedThreadSafe<NativeHostChannel>;
+  ~NativeHostChannel();
+  void Pump(base::Process process,
+            ReadyCallback ready,
+            base::OnceClosure exited,
+            GatewayCallback gateway,
+            bool offer_client_connection);
+  bool QueueFrame(base::DictValue message, const std::atomic<bool>& ready);
+
+  base::win::ScopedHandle input_;
+  base::win::ScopedHandle output_;
+  base::win::ScopedHandle error_;
+  const base::Uuid browser_epoch_;
+  const base::Uuid launch_id_;
+  const std::optional<NativeHostPrincipal> principal_;
+  base::WaitableEvent close_input_;
+  base::WaitableEvent drained_;
+  base::Lock outgoing_lock_;
+  std::deque<std::string> outgoing_ GUARDED_BY(outgoing_lock_);
+  std::atomic<bool> gateway_ready_{false};
+  std::atomic<bool> client_connection_ready_{false};
+  std::atomic<bool> workspace_ready_{false};
+  std::atomic<int> gateway_frames_{0};
+};
+
+struct NativeHostLaunch {
+  base::Process process{};
+  scoped_refptr<NativeHostChannel> channel;
+};
+
+NativeHostLaunch LaunchNativeHarnessHost(
+    const base::FilePath& executable,
+    const base::FilePath& database,
+    const base::Uuid& browser_epoch,
+    std::optional<NativeHostPrincipal> principal = std::nullopt,
+    std::optional<std::string> client_extension_id = std::nullopt);
+#endif
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_SERVER_SERVER_PROCESS_LAUNCHER_H_

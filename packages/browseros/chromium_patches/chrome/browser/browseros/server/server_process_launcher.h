diff --git a/chrome/browser/browseros/server/server_process_launcher.h b/chrome/browser/browseros/server/server_process_launcher.h
new file mode 100644
index 0000000000000000000000000000000000000000..115a612991360cbb4246d67cb3d81b98af9a15ba
--- /dev/null
+++ b/chrome/browser/browseros/server/server_process_launcher.h
@@ -0,0 +1,80 @@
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
+#include <cstdint>
+#include <string>
+
+#include "base/functional/callback_forward.h"
+#include "base/memory/ref_counted.h"
+#include "base/synchronization/waitable_event.h"
+#include "base/uuid.h"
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
+
+// 父端仅由一个后台泵读写，Manager 按启动代次持有关闭和回收权。
+class NativeHostChannel : public base::RefCountedThreadSafe<NativeHostChannel> {
+ public:
+  using ReadyCallback = base::OnceCallback<void(std::string host_epoch)>;
+
+  NativeHostChannel(base::win::ScopedHandle input,
+                    base::win::ScopedHandle output,
+                    base::win::ScopedHandle error,
+                    const base::Uuid& browser_epoch,
+                    const base::Uuid& launch_id);
+  void Start(base::Process process,
+             ReadyCallback ready,
+             base::OnceClosure exited);
+  void CloseInput();
+  bool WaitForDrain();
+
+ private:
+  friend class base::RefCountedThreadSafe<NativeHostChannel>;
+  ~NativeHostChannel();
+  void Pump(base::Process process,
+            ReadyCallback ready,
+            base::OnceClosure exited);
+
+  base::win::ScopedHandle input_;
+  base::win::ScopedHandle output_;
+  base::win::ScopedHandle error_;
+  const base::Uuid browser_epoch_;
+  const base::Uuid launch_id_;
+  base::WaitableEvent close_input_;
+  base::WaitableEvent drained_;
+};
+
+struct NativeHostLaunch {
+  base::Process process{};
+  scoped_refptr<NativeHostChannel> channel;
+};
+
+NativeHostLaunch LaunchNativeHarnessHost(const base::FilePath& executable,
+                                         const base::FilePath& database,
+                                         const base::Uuid& browser_epoch);
+#endif
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_SERVER_SERVER_PROCESS_LAUNCHER_H_

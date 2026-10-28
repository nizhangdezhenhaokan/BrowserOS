diff --git a/chrome/browser/browseros/python/python_collection_broker_win.h b/chrome/browser/browseros/python/python_collection_broker_win.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_collection_broker_win.h
@@ -0,0 +1,39 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_COLLECTION_BROKER_WIN_H_
+#define CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_COLLECTION_BROKER_WIN_H_
+
+#include <memory>
+
+#include "base/command_line.h"
+#include "base/process/launch.h"
+
+namespace browseros {
+
+// Per-invocation capability passed only through explicitly inherited pipe
+// handles. The browser validates the method/path, constructs the HTTP request,
+// and connects only to 127.0.0.1:27084. All I/O is polled without blocking the
+// Python worker's cancellation/deadline checks. No retries or redirects.
+class PythonCollectionBroker {
+ public:
+  PythonCollectionBroker();
+  ~PythonCollectionBroker();
+  PythonCollectionBroker(const PythonCollectionBroker&) = delete;
+  PythonCollectionBroker& operator=(const PythonCollectionBroker&) = delete;
+
+  bool Initialize();
+  void ConfigureLaunch(base::CommandLine& command,
+                       base::LaunchOptions& options);
+  void OnLaunched();
+  void Poll();
+
+ private:
+  struct Impl;
+  std::unique_ptr<Impl> impl_;
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_COLLECTION_BROKER_WIN_H_

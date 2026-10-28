diff --git a/chrome/browser/browseros/collection/collection_service_process.h b/chrome/browser/browseros/collection/collection_service_process.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/collection/collection_service_process.h
@@ -0,0 +1,74 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_COLLECTION_COLLECTION_SERVICE_PROCESS_H_
+#define CHROME_BROWSER_BROWSEROS_COLLECTION_COLLECTION_SERVICE_PROCESS_H_
+
+#include <string>
+#include <string_view>
+
+#include "base/files/file_path.h"
+#include "base/process/process.h"
+#include "base/time/time.h"
+#include "base/values.h"
+#include "base/win/scoped_handle.h"
+
+namespace browseros {
+
+inline constexpr char kCollectionServiceStatusPref[] =
+    "browseros.collection_service.status";
+inline constexpr int kCollectionServicePort = 27084;
+inline constexpr int kCollectionServiceMaxRestarts = 3;
+inline constexpr std::string_view kCollectionQueueNames[] = {
+    "财务报账审核", "最晚付款日审核", "预算处项目评审", "商旅报销审核"};
+
+struct CollectionHealth {
+  bool identity_matches = false;
+  bool ready = false;
+  base::DictValue queues;
+};
+
+CollectionHealth ParseCollectionHealth(std::string_view json);
+
+// All methods, including destruction, run on one blocking worker sequence.
+// Owns only the process it creates and its private kill-on-close job.
+class CollectionServiceProcess {
+ public:
+  CollectionServiceProcess(base::FilePath browser_executable,
+                           base::FilePath user_data_dir);
+  // Explicit paths allow isolated process/HTTP fixtures without a live service.
+  CollectionServiceProcess(base::FilePath browser_executable,
+                           base::FilePath user_data_dir,
+                           base::FilePath python_executable,
+                           base::FilePath service_dir);
+  ~CollectionServiceProcess();
+  base::DictValue Poll();
+
+ private:
+  void Launch();
+  void Fail(std::string message, bool retry);
+  void Stop(bool graceful);
+  base::DictValue Snapshot() const;
+
+  const base::FilePath browser_executable_;
+  const base::FilePath service_dir_;
+  const base::FilePath python_executable_;
+  const base::FilePath state_dir_;
+  const base::FilePath log_dir_;
+  base::Process process_;
+  base::win::ScopedHandle job_;
+  base::TimeTicks launched_at_;
+  base::TimeTicks retry_at_;
+  base::TimeTicks last_ready_at_;
+  base::TimeTicks unhealthy_since_;
+  std::string state_ = "starting";
+  std::string error_;
+  base::DictValue queues_;
+  int restarts_ = 0;
+  bool terminal_ = false;
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_COLLECTION_COLLECTION_SERVICE_PROCESS_H_

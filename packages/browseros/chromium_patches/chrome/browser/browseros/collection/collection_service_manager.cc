diff --git a/chrome/browser/browseros/collection/collection_service_manager.cc b/chrome/browser/browseros/collection/collection_service_manager.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/collection/collection_service_manager.cc
@@ -0,0 +1,98 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/collection/collection_service_manager.h"
+
+#include "base/base_paths.h"
+#include "base/functional/bind.h"
+#include "base/path_service.h"
+#include "base/task/thread_pool.h"
+#include "build/build_config.h"
+#include "chrome/browser/browser_process.h"
+#include "chrome/browser/browseros/core/browseros_product.h"
+#include "chrome/common/chrome_paths.h"
+#include "components/prefs/pref_service.h"
+
+namespace browseros {
+
+CollectionServiceManager* CollectionServiceManager::GetInstance() {
+  static base::NoDestructor<CollectionServiceManager> instance;
+  return instance.get();
+}
+
+CollectionServiceManager::CollectionServiceManager() = default;
+CollectionServiceManager::~CollectionServiceManager() = default;
+
+void CollectionServiceManager::Start() {
+  if (started_ || IsBrowserClawProduct()) {
+    return;
+  }
+#if defined(ARCH_CPU_X86_64)
+  started_ = true;
+  base::FilePath executable;
+  base::FilePath user_data;
+  if (!base::PathService::Get(base::FILE_EXE, &executable) ||
+      !base::PathService::Get(chrome::DIR_USER_DATA, &user_data)) {
+    base::DictValue status;
+    status.Set("state", "failed");
+    status.Set("error",
+               "Cannot resolve browser executable or user data directory");
+    Publish(std::move(status));
+    return;
+  }
+  base::DictValue status;
+  status.Set("state", "starting");
+  Publish(std::move(status));
+  worker_ = base::SequenceBound<CollectionServiceProcess>(
+      base::ThreadPool::CreateSequencedTaskRunner(
+          {base::MayBlock(), base::TaskPriority::BEST_EFFORT,
+           base::TaskShutdownBehavior::BLOCK_SHUTDOWN}),
+      executable, user_data);
+  Poll();
+#endif
+}
+
+void CollectionServiceManager::Publish(base::DictValue status) {
+  if (auto* prefs = g_browser_process->local_state()) {
+    // The default store is in memory only, so stale readiness is never
+    // persisted.
+    prefs->SetDefaultPrefValue(kCollectionServiceStatusPref,
+                               base::Value(std::move(status)));
+  }
+}
+
+void CollectionServiceManager::Poll() {
+  worker_.AsyncCall(&CollectionServiceProcess::Poll)
+      .Then(base::BindOnce(&CollectionServiceManager::OnStatus,
+                           weak_factory_.GetWeakPtr()));
+}
+
+void CollectionServiceManager::OnStatus(base::DictValue status) {
+  const auto* state = status.FindString("state");
+  bool terminal = state && (*state == "failed" || *state == "port_conflict");
+  Publish(std::move(status));
+  if (!terminal) {
+    // Poll process liveness frequently; the worker limits healthy HTTP checks
+    // to ten-minute intervals. Keep at most one blocking operation pending.
+    timer_.Start(FROM_HERE, base::Seconds(2), this,
+                 &CollectionServiceManager::Poll);
+  }
+}
+
+void CollectionServiceManager::Shutdown() {
+  if (!started_) {
+    return;
+  }
+  started_ = false;
+  timer_.Stop();
+  weak_factory_.InvalidateWeakPtrs();
+  base::DictValue status;
+  status.Set("state", "stopping");
+  Publish(std::move(status));
+  // Destruction is queued behind any in-flight launch. BLOCK_SHUTDOWN ensures
+  // it closes the job/reaps the child even after the UI loop has stopped.
+  worker_.Reset();
+}
+
+}  // namespace browseros

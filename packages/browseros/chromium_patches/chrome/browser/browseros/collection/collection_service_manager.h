diff --git a/chrome/browser/browseros/collection/collection_service_manager.h b/chrome/browser/browseros/collection/collection_service_manager.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/collection/collection_service_manager.h
@@ -0,0 +1,39 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_COLLECTION_COLLECTION_SERVICE_MANAGER_H_
+#define CHROME_BROWSER_BROWSEROS_COLLECTION_COLLECTION_SERVICE_MANAGER_H_
+
+#include "base/memory/weak_ptr.h"
+#include "base/no_destructor.h"
+#include "base/threading/sequence_bound.h"
+#include "base/timer/timer.h"
+#include "chrome/browser/browseros/collection/collection_service_process.h"
+
+namespace browseros {
+
+// UI sequence facade. All filesystem, HTTP and process work stays on a worker.
+class CollectionServiceManager {
+ public:
+  static CollectionServiceManager* GetInstance();
+  void Start();
+  void Shutdown();
+
+ private:
+  friend class base::NoDestructor<CollectionServiceManager>;
+  CollectionServiceManager();
+  ~CollectionServiceManager();
+  void Poll();
+  void OnStatus(base::DictValue status);
+  void Publish(base::DictValue status);
+
+  bool started_ = false;
+  base::OneShotTimer timer_;
+  base::SequenceBound<CollectionServiceProcess> worker_;
+  base::WeakPtrFactory<CollectionServiceManager> weak_factory_{this};
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_COLLECTION_COLLECTION_SERVICE_MANAGER_H_

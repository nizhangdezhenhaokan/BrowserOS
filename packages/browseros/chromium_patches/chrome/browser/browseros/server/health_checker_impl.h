diff --git a/chrome/browser/browseros/server/health_checker_impl.h b/chrome/browser/browseros/server/health_checker_impl.h
new file mode 100644
index 0000000000000000000000000000000000000000..b1a1a40d314cb2cdcf865fb1a8eb60ebc8941114
--- /dev/null
+++ b/chrome/browser/browseros/server/health_checker_impl.h
@@ -0,0 +1,54 @@
+// Copyright 2024 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_SERVER_HEALTH_CHECKER_IMPL_H_
+#define CHROME_BROWSER_BROWSEROS_SERVER_HEALTH_CHECKER_IMPL_H_
+
+#include <memory>
+
+#include "base/memory/scoped_refptr.h"
+#include "base/memory/weak_ptr.h"
+#include "chrome/browser/browseros/server/health_checker.h"
+
+namespace net {
+class HttpResponseHeaders;
+}
+
+namespace network {
+class SharedURLLoaderFactory;
+class SimpleURLLoader;
+}
+
+namespace browseros {
+
+// Production implementation of HealthChecker.
+// Uses network::SimpleURLLoader to make HTTP requests.
+class HealthCheckerImpl : public HealthChecker {
+ public:
+  HealthCheckerImpl();
+  explicit HealthCheckerImpl(
+      scoped_refptr<network::SharedURLLoaderFactory> url_loader_factory);
+  ~HealthCheckerImpl() override;
+
+  HealthCheckerImpl(const HealthCheckerImpl&) = delete;
+  HealthCheckerImpl& operator=(const HealthCheckerImpl&) = delete;
+
+  // HealthChecker implementation:
+  void Cancel() override;
+  void CheckHealth(int port,
+                   const std::string& path,
+                   base::OnceCallback<void(bool success)> callback) override;
+
+ private:
+  void OnRequestComplete(base::OnceCallback<void(bool success)> callback,
+                         scoped_refptr<net::HttpResponseHeaders> headers);
+
+  scoped_refptr<network::SharedURLLoaderFactory> url_loader_factory_;
+  std::unique_ptr<network::SimpleURLLoader> url_loader_;
+  base::WeakPtrFactory<HealthCheckerImpl> weak_factory_{this};
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_SERVER_HEALTH_CHECKER_IMPL_H_

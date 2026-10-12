diff --git a/chrome/browser/browseros/server/test/mock_health_checker.h b/chrome/browser/browseros/server/test/mock_health_checker.h
new file mode 100644
index 0000000000000000000000000000000000000000..8ac5649af5dbc6dc9f70dd12ed6150e7d9196d1f
--- /dev/null
+++ b/chrome/browser/browseros/server/test/mock_health_checker.h
@@ -0,0 +1,31 @@
+// Copyright 2024 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_SERVER_TEST_MOCK_HEALTH_CHECKER_H_
+#define CHROME_BROWSER_BROWSEROS_SERVER_TEST_MOCK_HEALTH_CHECKER_H_
+
+#include "chrome/browser/browseros/server/health_checker.h"
+#include "testing/gmock/include/gmock/gmock.h"
+
+namespace browseros {
+
+class MockHealthChecker : public HealthChecker {
+ public:
+  MockHealthChecker();
+  ~MockHealthChecker() override;
+
+  MockHealthChecker(const MockHealthChecker&) = delete;
+  MockHealthChecker& operator=(const MockHealthChecker&) = delete;
+
+  MOCK_METHOD(void, Cancel, (), (override));
+
+  MOCK_METHOD(void,
+              CheckHealth,
+              (int, const std::string&, base::OnceCallback<void(bool)>),
+              (override));
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_SERVER_TEST_MOCK_HEALTH_CHECKER_H_

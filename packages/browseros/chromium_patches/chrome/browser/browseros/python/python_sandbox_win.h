diff --git a/chrome/browser/browseros/python/python_sandbox_win.h b/chrome/browser/browseros/python/python_sandbox_win.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_sandbox_win.h
@@ -0,0 +1,45 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_SANDBOX_WIN_H_
+#define CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_SANDBOX_WIN_H_
+
+#include <windows.h>
+
+#include <optional>
+#include <string>
+#include <vector>
+
+#include "base/files/file_path.h"
+#include "base/win/sid.h"
+
+namespace browseros {
+
+// A fresh LPAC identity per invocation. OS access checks also apply to ctypes,
+// native extensions and child processes; Python-level hooks are not a boundary.
+class PythonSandbox {
+ public:
+  PythonSandbox();
+  ~PythonSandbox();
+  PythonSandbox(const PythonSandbox&) = delete;
+  PythonSandbox& operator=(const PythonSandbox&) = delete;
+
+  bool Initialize(const base::FilePath& skill_directory,
+                  const base::FilePath& runtime_directory,
+                  std::string* error);
+  SECURITY_CAPABILITIES* capabilities() { return &security_capabilities_; }
+
+ private:
+  base::FilePath skill_directory_;
+  std::wstring profile_name_;
+  bool registered_ = false;
+  std::optional<base::win::Sid> package_sid_;
+  std::vector<base::win::Sid> capabilities_;
+  std::vector<SID_AND_ATTRIBUTES> capability_attributes_;
+  SECURITY_CAPABILITIES security_capabilities_ = {};
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_PYTHON_PYTHON_SANDBOX_WIN_H_

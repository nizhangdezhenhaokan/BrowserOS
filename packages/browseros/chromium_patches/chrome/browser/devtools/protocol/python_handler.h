diff --git a/chrome/browser/devtools/protocol/python_handler.h b/chrome/browser/devtools/protocol/python_handler.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/devtools/protocol/python_handler.h
@@ -0,0 +1,76 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_DEVTOOLS_PROTOCOL_PYTHON_HANDLER_H_
+#define CHROME_BROWSER_DEVTOOLS_PROTOCOL_PYTHON_HANDLER_H_
+
+#include <map>
+#include <memory>
+#include <optional>
+#include <string>
+
+#include "base/memory/weak_ptr.h"
+#include "chrome/browser/browseros/python/python_process.h"
+#include "chrome/browser/devtools/protocol/python.h"
+
+// Owned by one trusted, browser-level DevTools session. Disconnecting destroys
+// the runners and requests termination of all scripts owned by that session.
+class PythonHandler : public protocol::Python::Backend {
+ public:
+  explicit PythonHandler(protocol::UberDispatcher* dispatcher,
+                         base::FilePath skill_catalog_directory = {});
+  ~PythonHandler() override;
+
+  protocol::Response Start(
+      const std::string& execution_id,
+      const std::string& script_path,
+      const std::string& skill_directory,
+      std::unique_ptr<protocol::Array<std::string>> arguments,
+      std::optional<std::string> working_directory,
+      std::optional<int> timeout_ms,
+      std::optional<int> max_output_bytes,
+      std::optional<std::string> credential_context_id = std::nullopt,
+      std::optional<std::string> conversation_id = std::nullopt,
+      std::optional<std::string> credential_ref = std::nullopt,
+      std::optional<std::string> input_json = std::nullopt) override;
+  protocol::Response RequestCredentials(
+      const std::string& credential_context_id,
+      const std::string& conversation_id,
+      const std::string& skill_id,
+      std::optional<bool> replace,
+      std::optional<bool> reuse_only,
+      std::string* out_request_id,
+      std::string* out_status,
+      std::optional<std::string>* out_credential_ref) override;
+  protocol::Response GetCredentialRequest(
+      const std::string& credential_context_id,
+      const std::string& request_id,
+      std::string* out_status,
+      std::optional<std::string>* out_credential_ref) override;
+  protocol::Response CancelCredentialRequest(
+      const std::string& credential_context_id,
+      const std::string& request_id) override;
+  protocol::Response ClearConversationCredentials(
+      const std::string& credential_context_id,
+      const std::string& conversation_id) override;
+  protocol::Response GetResult(
+      const std::string& execution_id,
+      bool* out_running,
+      std::unique_ptr<protocol::Python::ExecutionResult>* out_result) override;
+  protocol::Response Terminate(const std::string& execution_id) override;
+
+ private:
+  struct Execution {
+    std::unique_ptr<browseros::PythonProcess> process;
+    std::optional<browseros::PythonProcessResult> result;
+  };
+  void OnComplete(const std::string& execution_id,
+                  browseros::PythonProcessResult result);
+
+  std::map<std::string, Execution> executions_;
+  const base::FilePath skill_catalog_directory_;
+  base::WeakPtrFactory<PythonHandler> weak_factory_{this};
+};
+
+#endif  // CHROME_BROWSER_DEVTOOLS_PROTOCOL_PYTHON_HANDLER_H_

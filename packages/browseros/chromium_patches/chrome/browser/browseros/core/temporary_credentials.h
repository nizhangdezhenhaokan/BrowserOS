diff --git a/chrome/browser/browseros/core/temporary_credentials.h b/chrome/browser/browseros/core/temporary_credentials.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/core/temporary_credentials.h
@@ -0,0 +1,91 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_CORE_TEMPORARY_CREDENTIALS_H_
+#define CHROME_BROWSER_BROWSEROS_CORE_TEMPORARY_CREDENTIALS_H_
+
+#include <atomic>
+#include <map>
+#include <memory>
+#include <optional>
+#include <string>
+
+#include "base/time/time.h"
+
+namespace browseros {
+
+void WipeCredentialString(std::string& value);
+
+struct CredentialRequestInfo {
+  std::string request_id;
+  std::string conversation_id;
+  std::string skill_id;
+  std::string status;
+  std::string credential_ref;
+};
+
+struct CredentialInput {
+  std::string json;
+  std::string account;
+  std::string password;
+  std::shared_ptr<std::atomic_bool> revoked;
+};
+
+// UI-sequence only. Secrets never have a persistence or a readback API.
+class TemporaryCredentials {
+ public:
+  static TemporaryCredentials& Get();
+  TemporaryCredentials();
+  ~TemporaryCredentials();
+  std::string ContextForOwner(const void* owner);
+  std::optional<CredentialRequestInfo> Request(const std::string& context,
+                                               const std::string& conversation,
+                                               const std::string& skill,
+                                               bool replace = false,
+                                               bool reuse_only = false);
+  std::optional<CredentialRequestInfo> Status(const std::string& context,
+                                              const std::string& request);
+  std::optional<CredentialRequestInfo> PendingForOwner(
+      const void* owner,
+      const std::string& conversation);
+  bool Submit(const void* owner,
+              const std::string& request,
+              std::string account,
+              std::string password);
+  // Accept explicit credentials from the bundled composer before a form exists.
+  bool Provide(const void* owner,
+               const std::string& skill,
+               std::string account,
+               std::string password);
+  bool Cancel(const std::string& context, const std::string& request);
+  bool CancelForOwner(const void* owner, const std::string& request);
+  // Removes form requests only; submitted credentials belong to the owner.
+  void ClearConversation(const std::string& context,
+                         const std::string& conversation);
+  void ClearOwner(const void* owner);
+  std::optional<CredentialInput> PrepareInput(const std::string& context,
+                                              const std::string& conversation,
+                                              const std::string& credential_ref,
+                                              const std::string& skill,
+                                              const std::string& input_json);
+  static bool IsSupportedSkill(const std::string& skill);
+
+ private:
+  struct Entry {
+    CredentialRequestInfo info;
+    std::string context;
+    std::string account;
+    std::string password;
+    base::TimeTicks created;
+    std::shared_ptr<std::atomic_bool> revoked =
+        std::make_shared<std::atomic_bool>(false);
+    ~Entry();
+  };
+  void ExpirePending();
+  std::map<std::string, const void*> contexts_;
+  std::map<std::string, std::unique_ptr<Entry>> entries_;
+};
+
+}  // namespace browseros
+#endif  // CHROME_BROWSER_BROWSEROS_CORE_TEMPORARY_CREDENTIALS_H_

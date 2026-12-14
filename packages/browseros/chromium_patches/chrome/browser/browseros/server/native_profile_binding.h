diff --git a/chrome/browser/browseros/server/native_profile_binding.h b/chrome/browser/browseros/server/native_profile_binding.h
new file mode 100644
index 0000000000..41beda6aab
--- /dev/null
+++ b/chrome/browser/browseros/server/native_profile_binding.h
@@ -0,0 +1,56 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_SERVER_NATIVE_PROFILE_BINDING_H_
+#define CHROME_BROWSER_BROWSEROS_SERVER_NATIVE_PROFILE_BINDING_H_
+
+#include <memory>
+#include <optional>
+
+#include "base/files/file_path.h"
+#include "base/functional/callback.h"
+#include "base/scoped_observation.h"
+#include "base/unguessable_token.h"
+#include "chrome/browser/browseros/server/server_process_launcher.h"
+#include "chrome/browser/profiles/profile_observer.h"
+
+namespace content {
+class BrowserContext;
+}
+
+namespace browseros {
+
+// UI 序列持有本次启动选定的 Profile，销毁通知同步关闭原 owner。
+class NativeProfileBinding : public ProfileObserver {
+ public:
+  static std::optional<NativeHostPrincipal> ResolveStartupPrincipal(
+      Profile& profile);
+  static std::unique_ptr<NativeProfileBinding> Create(
+      Profile& profile,
+      NativeHostPrincipal principal,
+      base::OnceClosure on_destroyed);
+  ~NativeProfileBinding() override;
+
+  bool Matches(const content::BrowserContext* context) const;
+  Profile* profile() { return observation_.GetSource(); }
+  const NativeHostPrincipal& principal() const { return principal_; }
+  const base::UnguessableToken& token() const { return token_; }
+  const base::FilePath& execution_dir() const { return execution_dir_; }
+
+ private:
+  NativeProfileBinding(Profile& profile,
+                       NativeHostPrincipal principal,
+                       base::OnceClosure on_destroyed);
+  void OnProfileWillBeDestroyed(Profile* profile) override;
+
+  const NativeHostPrincipal principal_;
+  const base::UnguessableToken token_;
+  const base::FilePath execution_dir_;
+  base::OnceClosure on_destroyed_;
+  base::ScopedObservation<Profile, ProfileObserver> observation_{this};
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_SERVER_NATIVE_PROFILE_BINDING_H_

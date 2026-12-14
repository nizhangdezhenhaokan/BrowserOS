diff --git a/chrome/browser/browseros/server/native_profile_binding.cc b/chrome/browser/browseros/server/native_profile_binding.cc
new file mode 100644
index 0000000000..be3b6c9734
--- /dev/null
+++ b/chrome/browser/browseros/server/native_profile_binding.cc
@@ -0,0 +1,95 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/server/native_profile_binding.h"
+
+#include <utility>
+
+#include "base/check.h"
+#include "base/memory/ptr_util.h"
+#include "base/uuid.h"
+#include "base/values.h"
+#include "chrome/browser/browseros/core/browseros_prefs.h"
+#include "chrome/browser/profiles/profile.h"
+#include "content/public/browser/browser_thread.h"
+
+namespace browseros {
+
+namespace {
+
+bool IsBindableProfile(Profile& profile) {
+  return profile.IsRegularProfile() && !profile.IsOffTheRecord() &&
+         !profile.ShutdownStarted() && profile.GetPath().IsAbsolute();
+}
+
+}  // namespace
+
+std::optional<NativeHostPrincipal> NativeProfileBinding::ResolveStartupPrincipal(
+    Profile& profile) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (!IsBindableProfile(profile)) {
+    return std::nullopt;
+  }
+  PrefService& preferences = *profile.GetPrefs();
+  const auto status = preferences.GetInitializationStatus();
+  if (preferences.ReadOnly() ||
+      (status != PrefService::INITIALIZATION_STATUS_SUCCESS &&
+       status != PrefService::INITIALIZATION_STATUS_CREATED_NEW_PREF_STORE)) {
+    return std::nullopt;
+  }
+  const base::Value* stored =
+      preferences.GetUserPrefValue(prefs::kHarnessNativeProfileId);
+  std::string id;
+  if (stored) {
+    // 损坏的身份不能被静默替换，否则会失去原账本的归属。
+    if (!stored->is_string() ||
+        !base::Uuid::ParseLowercase(stored->GetString()).is_valid()) {
+      return std::nullopt;
+    }
+    id = stored->GetString();
+  } else {
+    id = base::Uuid::GenerateRandomV4().AsLowercaseString();
+    preferences.SetString(prefs::kHarnessNativeProfileId, id);
+  }
+  return NativeHostPrincipal{id, "local:" + id};
+}
+
+std::unique_ptr<NativeProfileBinding> NativeProfileBinding::Create(
+    Profile& profile,
+    NativeHostPrincipal principal,
+    base::OnceClosure on_destroyed) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (!IsBindableProfile(profile) || !principal.IsValid()) {
+    return nullptr;
+  }
+  return base::WrapUnique(new NativeProfileBinding(
+      profile, std::move(principal), std::move(on_destroyed)));
+}
+
+NativeProfileBinding::NativeProfileBinding(Profile& profile,
+                                           NativeHostPrincipal principal,
+                                           base::OnceClosure on_destroyed)
+    : principal_(std::move(principal)),
+      token_(profile.UniqueToken()),
+      execution_dir_(profile.GetPath().Append(FILE_PATH_LITERAL(".browseros"))),
+      on_destroyed_(std::move(on_destroyed)) {
+  observation_.Observe(&profile);
+}
+
+NativeProfileBinding::~NativeProfileBinding() = default;
+
+bool NativeProfileBinding::Matches(
+    const content::BrowserContext* context) const {
+  return context && observation_.GetSource() == context &&
+         context->UniqueToken() == token_;
+}
+
+void NativeProfileBinding::OnProfileWillBeDestroyed(Profile* profile) {
+  DCHECK_EQ(observation_.GetSource(), profile);
+  // 先封闭授权，再交给 manager 收尾，回调允许同步释放本对象。
+  observation_.Reset();
+  std::move(on_destroyed_).Run();
+}
+
+}  // namespace browseros

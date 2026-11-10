diff --git a/chrome/browser/profiles/profile_attributes_entry.cc b/chrome/browser/profiles/profile_attributes_entry.cc
index 81c9c0f7b1db88acfd0af3130122fd4538ede6d1..f63d58d0ddf06a3661a6244f9000f27178ba214c 100644
--- a/chrome/browser/profiles/profile_attributes_entry.cc
+++ b/chrome/browser/profiles/profile_attributes_entry.cc
@@ -20,6 +20,7 @@
 #include "chrome/browser/signin/signin_util.h"
 #include "chrome/browser/ui/profiles/profile_colors_util.h"
 #include "chrome/common/pref_names.h"
+#include "chrome/grit/branded_strings.h"
 #include "components/policy/core/browser/browser_policy_connector.h"
 #include "components/prefs/pref_registry_simple.h"
 #include "components/prefs/pref_service.h"
@@ -32,6 +33,7 @@
 #include "components/signin/public/identity_manager/tribool.h"
 #include "components/sync/base/features.h"
 #include "google_apis/gaia/gaia_id.h"
+#include "ui/base/l10n/l10n_util.h"
 #include "ui/base/resource/resource_bundle.h"
 #include "ui/gfx/canvas.h"
 #include "ui/gfx/color_utils.h"
@@ -215,7 +217,13 @@ std::u16string ProfileAttributesEntry::GetLocalProfileName() const {
   if (!GetEnterpriseProfileLabel().empty()) {
     return GetEnterpriseProfileLabel();
   }
-  return GetString16(kNameKey);
+  const std::u16string name = GetString16(kNameKey);
+  // Existing profiles may still store the untranslated default name. Localize
+  // it when displaying it without changing stored or user-chosen names.
+  if (IsUsingDefaultName() && name == u"Your GensideAI") {
+    return l10n_util::GetStringUTF16(IDS_PROFILE_MENU_PLACEHOLDER_PROFILE_NAME);
+  }
+  return name;
 }
 
 std::u16string ProfileAttributesEntry::GetEnterpriseProfileLabel() const {

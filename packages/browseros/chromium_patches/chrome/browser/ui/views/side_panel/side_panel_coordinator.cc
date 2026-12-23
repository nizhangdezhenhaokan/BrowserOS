diff --git a/chrome/browser/ui/views/side_panel/side_panel_coordinator.cc b/chrome/browser/ui/views/side_panel/side_panel_coordinator.cc
index 7898391cc7d91e1e19e939ddfede0fac3d352da0..063bdcdf2795a0139b860c1eaa453d90aba6e42d 100644
--- a/chrome/browser/ui/views/side_panel/side_panel_coordinator.cc
+++ b/chrome/browser/ui/views/side_panel/side_panel_coordinator.cc
@@ -16,6 +16,7 @@
 #include "chrome/browser/ui/browser.h"
 #include "chrome/browser/ui/browser_element_identifiers.h"
 #include "chrome/browser/ui/browser_window/public/browser_window_features.h"
+#include "chrome/browser/ui/extensions/extension_side_panel_utils.h"
 #include "chrome/browser/ui/side_panel/side_panel_entry_id.h"
 #include "chrome/browser/ui/side_panel/side_panel_entry_key.h"
 #include "chrome/browser/ui/side_panel/side_panel_entry_waiter.h"
@@ -38,9 +39,23 @@
 #include "chrome/browser/ui/views/toolbar/toolbar_view.h"
 #include "components/feature_engagement/public/event_constants.h"
 #include "components/feature_engagement/public/feature_constants.h"
+#include "components/tabs/public/tab_interface.h"
 #include "ui/base/unowned_user_data/scoped_unowned_user_data.h"
 #include "ui/views/view.h"
 
+namespace {
+
+bool IsEntryBlockedForActiveTab(BrowserWindowInterface& browser,
+                                const SidePanelEntryKey& key) {
+  const auto extension_id = key.extension_id();
+  auto* tab = browser.GetActiveTabInterface();
+  return extension_id && tab &&
+         extensions::side_panel_util::IsBrowserOSAgentSidePanelBlocked(
+             *extension_id, tab->GetContents());
+}
+
+}  // namespace
+
 DEFINE_USER_DATA(SidePanelCoordinator);
 
 SidePanelCoordinator::SidePanelCoordinator(BrowserWindowInterface* browser)
@@ -142,6 +157,10 @@ void SidePanelCoordinator::Show(
     return;
   }
 
+  if (IsEntryBlockedForActiveTab(*browser_, input.key)) {
+    return;
+  }
+
   SidePanelEntry* entry = GetEntryForUniqueKey(input);
 
   if (!IsSidePanelShowing()) {
@@ -255,6 +274,10 @@ void SidePanelCoordinator::PopulateSidePanel(
     std::optional<SidePanelOpenTrigger> open_trigger,
     SidePanelEntry* entry,
     std::optional<SidePanelNativeView> content_view) {
+  if (IsEntryBlockedForActiveTab(*browser_, unique_key.key)) {
+    return;
+  }
+
   SidePanel* side_panel = GetSidePanel();
   CHECK(side_panel);
 
@@ -335,9 +358,8 @@ void SidePanelCoordinator::PopulateSidePanel(
   entry->OnEntryShown();
   if (previous_entry) {
     previous_entry->OnEntryHidden();
-  } else {
-    content->RequestFocus();
   }
+  content->RequestFocus();
 
   side_panel->UpdateWidthOnEntryChanged();
 
@@ -358,12 +380,20 @@ void SidePanelCoordinator::MaybeShowEntryOnTabStripModelChanged(
     SidePanelRegistry* new_contextual_registry) {
   SidePanel* side_panel = GetSidePanel();
   CHECK(side_panel);
+  if (new_contextual_registry) {
+    auto entry = new_contextual_registry->GetActiveEntry();
+    if (entry && IsEntryBlockedForActiveTab(*browser_, (*entry)->key())) {
+      new_contextual_registry->ResetActiveEntry();
+    }
+  }
+
   // Show an entry in the following fallback order: new contextual registry's
   // active entry > active global entry > none (close the side panel).
   if (IsSidePanelShowing() && !side_panel->IsClosing()) {
     // Attempt to find a suitable entry to be shown after the tab switch and
     // if one is found, show it.
-    if (std::optional<UniqueKey> unique_key = GetNewActiveKeyOnTabChanged()) {
+    if (auto unique_key = GetNewActiveKeyOnTabChanged();
+        unique_key && !IsEntryBlockedForActiveTab(*browser_, unique_key->key)) {
       Show(unique_key.value(), SidePanelOpenTrigger::kTabChanged,
            /*suppress_animations=*/true);
     } else {

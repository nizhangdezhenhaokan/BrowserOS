diff --git a/chrome/browser/ui/toolbar/pinned_toolbar/pinned_toolbar_actions_model.cc b/chrome/browser/ui/toolbar/pinned_toolbar/pinned_toolbar_actions_model.cc
--- a/chrome/browser/ui/toolbar/pinned_toolbar/pinned_toolbar_actions_model.cc
+++ b/chrome/browser/ui/toolbar/pinned_toolbar/pinned_toolbar_actions_model.cc
@@ -16,6 +16,8 @@
 #include "base/observer_list.h"
 #include "base/strings/strcat.h"
 #include "base/values.h"
+#include "chrome/browser/browseros/core/browseros_action_utils.h"
+#include "chrome/browser/browseros/core/browseros_prefs.h"
 #include "chrome/browser/profiles/profile.h"
 #include "chrome/browser/ui/actions/chrome_action_id.h"
 #include "chrome/browser/ui/toolbar/pinned_toolbar/pinned_toolbar_actions_model_factory.h"
@@ -37,8 +39,21 @@
       base::BindRepeating(&PinnedToolbarActionsModel::UpdatePinnedActionIds,
                           base::Unretained(this)));
 
+  // Observe BrowserOS visibility prefs for reactive updates.
+  pref_change_registrar_.Add(
+      browseros::prefs::kShowAssistant,
+      base::BindRepeating(
+          &PinnedToolbarActionsModel::OnBrowserOSVisibilityPrefChanged,
+          base::Unretained(this)));
+  pref_change_registrar_.Add(
+      browseros::prefs::kShowToolbarLabels,
+      base::BindRepeating(
+          &PinnedToolbarActionsModel::OnBrowserOSLabelsPrefChanged,
+          base::Unretained(this)));
+
   // Initialize the model with the current state of the kPinnedActions pref.
   UpdatePinnedActionIds();
+  EnsureAlwaysPinnedActions();
 }
 
 PinnedToolbarActionsModel::~PinnedToolbarActionsModel() = default;
@@ -237,8 +252,11 @@
   if (!CanUpdate()) {
     return;
   }
+  // Chrome Labs is no longer automatically pinned for new profiles
+  // We keep this migration complete check to not affect users who already have
+  // it
   if (!pref_service_->GetBoolean(prefs::kPinnedChromeLabsMigrationComplete)) {
-    UpdatePinnedState(kActionShowChromeLabs, true);
+    // UpdatePinnedState(kActionShowChromeLabs, true);  // No longer auto-pin
     pref_service_->SetBoolean(prefs::kPinnedChromeLabsMigrationComplete, true);
   }
   if (!pref_service_->GetBoolean(prefs::kPinnedCastMigrationComplete)) {
@@ -255,6 +273,28 @@
     pref_service_->SetBoolean(prefs::kTabsFromOtherDevicesAutoPinnedMigration,
                               true);
   }
+}
+
+void PinnedToolbarActionsModel::EnsureAlwaysPinnedActions() {
+  // Only update if we're allowed to (not incognito/guest profiles).
+  if (!CanUpdate()) {
+    return;
+  }
+
+  const auto agent_extension_action_id = actions::ActionIdMap::StringToActionId(
+      SidePanelEntryKey(SidePanelEntryId::kExtension,
+                        browseros::kAgentExtensionId)
+          .ToString());
+  if (agent_extension_action_id && Contains(*agent_extension_action_id)) {
+    UpdatePinnedState(*agent_extension_action_id, false);
+  }
+
+  const bool should_pin_agent =
+      browseros::IsActiveBrowserOSExtension(browseros::kAgentExtensionId) &&
+      browseros::ShouldShowToolbarAction(kActionBrowserOSAgent, pref_service_);
+  UpdatePinnedState(kActionBrowserOSAgent, should_pin_agent);
+
+  // Note: Extension pinning is handled by ExtensionSidePanelManager
 }

 const std::vector<actions::ActionId>&
@@ -275,3 +315,20 @@
     list_of_values.Append(id_string.value());
   }
 }
+
+void PinnedToolbarActionsModel::OnBrowserOSVisibilityPrefChanged() {
+  // Re-evaluate which BrowserOS actions should be pinned.
+  EnsureAlwaysPinnedActions();
+
+  // Notify observers that actions may have changed.
+  for (Observer& observer : observers_) {
+    observer.OnActionsChanged();
+  }
+}
+
+void PinnedToolbarActionsModel::OnBrowserOSLabelsPrefChanged() {
+  // Notify observers so buttons can refresh their labels.
+  for (Observer& observer : observers_) {
+    observer.OnLabelsVisibilityChanged();
+  }
+}

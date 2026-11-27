diff --git a/chrome/browser/ui/views/side_panel/extensions/extension_side_panel_utils.cc b/chrome/browser/ui/views/side_panel/extensions/extension_side_panel_utils.cc
index 51d332fec4..4ea3e756e7 100644
--- a/chrome/browser/ui/views/side_panel/extensions/extension_side_panel_utils.cc
+++ b/chrome/browser/ui/views/side_panel/extensions/extension_side_panel_utils.cc
@@ -4,6 +4,12 @@
 
 #include "chrome/browser/ui/extensions/extension_side_panel_utils.h"
 
+#include <string>
+#include <string_view>
+
+#include "base/logging.h"
+#include "base/strings/string_util.h"
+#include "chrome/browser/browseros/core/browseros_constants.h"
 #include "chrome/browser/profiles/profile.h"
 #include "chrome/browser/ui/browser_window/public/browser_window_features.h"
 #include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
@@ -15,7 +21,9 @@
 #include "chrome/browser/ui/views/side_panel/extensions/extension_side_panel_manager.h"
 #include "chrome/browser/ui/views/side_panel/side_panel_coordinator.h"
 #include "content/public/browser/web_contents.h"
+#include "extensions/common/constants.h"
 #include "extensions/common/extension_id.h"
+#include "url/gurl.h"
 
 namespace extensions::side_panel_util {
 
@@ -34,6 +42,26 @@ bool IsKeyActiveInRegistry(SidePanelRegistry* registry,
 
 }  // namespace
 
+bool IsBrowserOSAgentSidePanelBlocked(const ExtensionId& extension_id,
+                                      content::WebContents* web_contents) {
+  if (extension_id != browseros::kAgentExtensionId || !web_contents) {
+    return false;
+  }
+
+  const GURL& url = web_contents->GetVisibleURL();
+  if (!url.SchemeIs(kExtensionScheme) ||
+      url.host() != browseros::kAgentExtensionId || url.path() != "/app.html") {
+    return false;
+  }
+
+  std::string_view route = url.ref();
+  route = route.substr(0, route.find_first_of("?#"));
+  route = base::TrimString(route, "/", base::TRIM_TRAILING);
+  const std::string path = base::ToLowerASCII(route);
+  return path == "/home" || path == "/skills" || path == "/skill-recorder" ||
+         path == "/scheduled";
+}
+
 // Defined in extension_side_panel_utils.h
 void ToggleExtensionSidePanel(BrowserWindowInterface* browser_window,
                               const ExtensionId& extension_id) {
@@ -200,4 +228,133 @@ void CloseContextualExtensionSidePanel(BrowserWindowInterface* browser_window,
   contextual_registry->ResetActiveEntry();
 }
 
+bool IsContextualExtensionSidePanelOpen(BrowserWindowInterface* browser_window,
+                                        content::WebContents* web_contents,
+                                        const ExtensionId& extension_id) {
+  LOG(INFO) << "browseros: IsContextualExtensionSidePanelOpen called for extension="
+            << extension_id;
+
+  if (!browser_window || !web_contents) {
+    LOG(WARNING) << "browseros: browser_window or web_contents is null";
+    return false;
+  }
+
+  const SidePanelEntry::Key extension_key(SidePanelEntry::Id::kExtension,
+                                          extension_id);
+
+  content::WebContents* active_web_contents =
+      browser_window->GetActiveTabInterface()->GetContents();
+
+  bool is_active_tab = (web_contents == active_web_contents);
+  LOG(INFO) << "browseros: is_active_tab=" << is_active_tab;
+
+  // If this is the active tab, check if the side panel is currently showing
+  // this extension's entry.
+  if (is_active_tab) {
+    SidePanelUI* side_panel_ui = browser_window->GetFeatures().side_panel_ui();
+    bool is_showing = side_panel_ui->IsSidePanelShowing();
+    LOG(INFO) << "browseros: side_panel is_showing=" << is_showing;
+    if (!is_showing) {
+      return false;
+    }
+    // Check if it's this extension's contextual panel that's showing.
+    tabs::TabInterface* tab = tabs::TabInterface::GetFromContents(web_contents);
+    SidePanelRegistry* contextual_registry =
+        SidePanelRegistry::From(tab);
+    bool is_active = IsKeyActiveInRegistry(contextual_registry, extension_key);
+    LOG(INFO) << "browseros: contextual panel is_active=" << is_active;
+    return is_active;
+  }
+
+  // For inactive tabs, check if the contextual panel is set as active
+  // (it will show when the tab becomes active).
+  tabs::TabInterface* tab = tabs::TabInterface::GetFromContents(web_contents);
+  SidePanelRegistry* contextual_registry =
+      SidePanelRegistry::From(tab);
+  bool is_active = IsKeyActiveInRegistry(contextual_registry, extension_key);
+  LOG(INFO) << "browseros: inactive tab contextual panel is_active=" << is_active;
+  return is_active;
+}
+
+bool ToggleContextualExtensionSidePanel(BrowserWindowInterface& browser_window,
+                                        content::WebContents& web_contents,
+                                        const ExtensionId& extension_id,
+                                        std::optional<bool> desired_state) {
+  LOG(INFO) << "browseros: ToggleContextualExtensionSidePanel called for extension="
+            << extension_id << ", desired_state="
+            << (desired_state.has_value() ? (desired_state.value() ? "open" : "close") : "toggle");
+
+  const SidePanelEntry::Key extension_key(SidePanelEntry::Id::kExtension,
+                                          extension_id);
+
+  content::WebContents* active_web_contents =
+      browser_window.GetActiveTabInterface()->GetContents();
+  tabs::TabInterface* tab = tabs::TabInterface::GetFromContents(&web_contents);
+  SidePanelRegistry* contextual_registry =
+      SidePanelRegistry::From(tab);
+
+  SidePanelUI* side_panel_ui = browser_window.GetFeatures().side_panel_ui();
+  bool is_active_tab = (&web_contents == active_web_contents);
+
+  // Background tabs remember an open panel in their contextual registry even
+  // though the window is showing another tab. Use the same state as
+  // browserosIsOpen() so explicit close and toggle can clear that remembered
+  // panel before the tab is activated.
+  const bool is_currently_open = IsContextualExtensionSidePanelOpen(
+      &browser_window, &web_contents, extension_id);
+
+  LOG(INFO) << "browseros: is_currently_open=" << is_currently_open
+            << ", is_active_tab=" << is_active_tab;
+
+  // Determine what action to take.
+  bool should_open;
+  if (desired_state.has_value()) {
+    should_open = desired_state.value();
+  } else {
+    // Toggle: open if closed, close if open.
+    should_open = !is_currently_open;
+  }
+
+  LOG(INFO) << "browseros: should_open=" << should_open;
+
+  // If already in desired state, return early.
+  if (should_open == is_currently_open) {
+    LOG(INFO) << "browseros: Already in desired state, no action needed";
+    return is_currently_open;
+  }
+
+  if (!should_open) {
+    LOG(INFO) << "browseros: Closing contextual panel";
+    // The visible window panel belongs to the active tab. The contextual close
+    // helper leaves it alone when the requested tab is in the background.
+    CloseContextualExtensionSidePanel(&browser_window, &web_contents,
+                                     extension_id);
+    // Clear the target's remembered entry immediately, including while an
+    // active panel is animating closed, so switching tabs cannot restore it.
+    contextual_registry->ResetActiveEntry();
+    return false;
+  } else {
+    LOG(INFO) << "browseros: Opening contextual panel";
+
+    SidePanelEntry* contextual_entry =
+        contextual_registry->GetEntryForKey(extension_key);
+    LOG(INFO) << "browseros: Got contextual_entry: "
+              << (contextual_entry ? "yes" : "no");
+
+    if (!contextual_entry) {
+      LOG(WARNING) << "browseros: No contextual entry found, cannot open";
+      return false;
+    }
+
+    contextual_registry->SetActiveEntry(contextual_entry);
+
+    if (is_active_tab) {
+      LOG(INFO) << "browseros: Calling side_panel_ui->Show() for active tab";
+      side_panel_ui->Show(extension_key);
+    }
+
+    return true;
+  }
+}
+
 }  // namespace extensions::side_panel_util

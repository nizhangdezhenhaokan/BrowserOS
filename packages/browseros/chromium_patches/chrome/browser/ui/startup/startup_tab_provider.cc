diff --git a/chrome/browser/ui/startup/startup_tab_provider.cc b/chrome/browser/ui/startup/startup_tab_provider.cc
--- a/chrome/browser/ui/startup/startup_tab_provider.cc
+++ b/chrome/browser/ui/startup/startup_tab_provider.cc
@@ -16,6 +16,7 @@
 #include "base/strings/string_util.h"
 #include "base/threading/thread_restrictions.h"
 #include "build/build_config.h"
+#include "chrome/browser/browseros/core/browseros_constants.h"
 #include "chrome/browser/first_run/first_run.h"
 #include "chrome/browser/prefs/session_startup_pref.h"
 #include "chrome/browser/privacy_sandbox/notice/desktop_entrypoint_handlers_helper.h"
@@ -144,7 +145,16 @@ StartupTabs StartupTabProviderImpl::GetNewTabPageTabs(
     const base::CommandLine& command_line,
     Profile* profile) const {
-  return GetNewTabPageTabsForState(
+  StartupTabs tabs = GetNewTabPageTabsForState(
       StartupBrowserCreator::GetSessionStartupPref(command_line, profile));
+
+  // Keep Chromium's native New Tab Page for every subsequently-created tab,
+  // while giving BrowserOS a dedicated GensideAI tab on a normal startup.
+  if (browseros::IsBrowserOSProduct() && !tabs.empty()) {
+    tabs.insert(tabs.begin(),
+                StartupTab(GURL(std::string("chrome-extension://") +
+                                browseros::kAgentExtensionId + "/app.html")));
+  }
+  return tabs;
 }
 
 StartupTabs StartupTabProviderImpl::GetCommandLineTabs(

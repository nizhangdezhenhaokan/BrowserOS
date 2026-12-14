diff --git a/chrome/browser/devtools/chrome_devtools_manager_delegate.cc b/chrome/browser/devtools/chrome_devtools_manager_delegate.cc
--- a/chrome/browser/devtools/chrome_devtools_manager_delegate.cc
+++ b/chrome/browser/devtools/chrome_devtools_manager_delegate.cc
@@ -48,6 +48,7 @@
 #include "components/guest_view/browser/guest_view_base.h"
 #include "components/keep_alive_registry/keep_alive_types.h"
 #include "components/keep_alive_registry/scoped_keep_alive.h"
+#include "components/sessions/content/session_tab_helper.h"
 #include "components/tabs/public/tab_interface.h"
 #include "content/public/browser/browser_thread.h"
 #include "content/public/browser/devtools_agent_host.h"
@@ -71,6 +72,10 @@
 #include "chromeos/constants/chromeos_features.h"
 #endif

+#if BUILDFLAG(IS_WIN)
+#include "chrome/browser/browseros/server/browseros_server_manager.h"
+#endif
+
 static_assert(!BUILDFLAG(IS_ANDROID),
               "This file should not be included in Android build");

@@ -341,6 +346,26 @@
   }

   return std::nullopt;
+}
+
+bool ChromeDevToolsManagerDelegate::GetTargetTabId(
+    content::WebContents* web_contents,
+    int* tab_id,
+    int* window_id) {
+#if BUILDFLAG(IS_WIN)
+  // Native 模式的 TargetInfo 查询和事件均省略旧 Tab／窗口映射。
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return false;
+  }
+#endif
+  SessionID sid = sessions::SessionTabHelper::IdForTab(web_contents);
+  if (!sid.is_valid())
+    return false;
+  *tab_id = sid.id();
+  SessionID wid =
+      sessions::SessionTabHelper::IdForWindowContainingTab(web_contents);
+  *window_id = wid.is_valid() ? wid.id() : -1;
+  return true;
 }

 std::string ChromeDevToolsManagerDelegate::GetTargetTitle(

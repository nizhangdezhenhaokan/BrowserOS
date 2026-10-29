diff --git a/extensions/browser/api_activity_monitor.cc b/extensions/browser/api_activity_monitor.cc
index 2abd13010e..db72160b5b 100644
--- a/extensions/browser/api_activity_monitor.cc
+++ b/extensions/browser/api_activity_monitor.cc
@@ -56,6 +56,10 @@ void OnApiFunctionCalled(content::BrowserContext* browser_context,
                          const ExtensionId& extension_id,
                          const std::string& api_name,
                          const base::ListValue& args) {
+  // This dedicated in-memory channel must never feed the extension activity DB.
+  if (api_name == "browserOS.submitTemporaryCredentials") {
+    return;
+  }
   if (g_function_monitor) {
     g_function_monitor(browser_context, extension_id, api_name, args);
   }

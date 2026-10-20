diff --git a/chrome/browser/devtools/chrome_devtools_session.cc b/chrome/browser/devtools/chrome_devtools_session.cc
--- a/chrome/browser/devtools/chrome_devtools_session.cc
+++ b/chrome/browser/devtools/chrome_devtools_session.cc
@@ -18,10 +18,12 @@
 #include "chrome/browser/devtools/features.h"
 #include "chrome/browser/devtools/protocol/ads_handler.h"
 #include "chrome/browser/devtools/protocol/autofill_handler.h"
+#include "chrome/browser/devtools/protocol/bookmarks_handler.h"
 #include "chrome/browser/devtools/protocol/browser_handler.h"
 #include "chrome/browser/devtools/protocol/cast_handler.h"
 #include "chrome/browser/devtools/protocol/emulation_handler.h"
 #include "chrome/browser/devtools/protocol/extensions_handler.h"
+#include "chrome/browser/devtools/protocol/history_handler.h"
 #include "chrome/browser/devtools/protocol/page_handler.h"
 #include "chrome/browser/devtools/protocol/pwa_handler.h"
 #include "chrome/browser/devtools/protocol/security_handler.h"
@@ -37,6 +39,11 @@
 #include "third_party/blink/public/common/features.h"
 #include "third_party/inspector_protocol/crdtp/dispatch.h"

+#if BUILDFLAG(IS_WIN) && defined(ARCH_CPU_X86_64) && \
+    BUILDFLAG(BROWSEROS_PRODUCT_BROWSEROS)
+#include "chrome/browser/devtools/protocol/python_handler.h"
+#endif
+
 #if BUILDFLAG(IS_CHROMEOS)
 #include "chrome/browser/devtools/protocol/window_manager_handler.h"
 #include "chromeos/dbus/constants/dbus_switches.h"
@@ -58,6 +65,14 @@
     content::DevToolsAgentHostClientChannel* channel)
     : dispatcher_(this), client_channel_(channel) {
   content::DevToolsAgentHost* agent_host = channel->GetAgentHost();
+#if BUILDFLAG(IS_WIN) && defined(ARCH_CPU_X86_64) && \
+    BUILDFLAG(BROWSEROS_PRODUCT_BROWSEROS)
+  if (agent_host->GetType() == content::DevToolsAgentHost::kTypeBrowser &&
+      channel->GetClient()->IsTrusted() &&
+      channel->GetClient()->MayReadLocalFiles()) {
+    python_handler_ = std::make_unique<PythonHandler>(&dispatcher_);
+  }
+#endif
   if (agent_host->GetWebContents() &&
       agent_host->GetType() == content::DevToolsAgentHost::kTypePage) {
     if (IsDomainAvailableToUntrustedClient<AdsHandler>() ||
@@ -124,6 +139,16 @@
       channel->GetClient()->IsTrusted()) {
     browser_handler_ =
         std::make_unique<BrowserHandler>(&dispatcher_, agent_host->GetId());
+  }
+  if (IsDomainAvailableToUntrustedClient<BookmarksHandler>() ||
+      channel->GetClient()->IsTrusted()) {
+    bookmarks_handler_ =
+        std::make_unique<BookmarksHandler>(&dispatcher_, agent_host->GetId());
+  }
+  if (IsDomainAvailableToUntrustedClient<HistoryHandler>() ||
+      channel->GetClient()->IsTrusted()) {
+    history_handler_ =
+        std::make_unique<HistoryHandler>(&dispatcher_, agent_host->GetId());
   }
   if (IsDomainAvailableToUntrustedClient<SystemInfoHandler>() ||
       channel->GetClient()->IsTrusted()) {

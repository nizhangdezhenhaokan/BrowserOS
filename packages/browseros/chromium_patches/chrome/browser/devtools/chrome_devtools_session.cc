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
@@ -37,12 +39,55 @@
 #include "third_party/blink/public/common/features.h"
 #include "third_party/inspector_protocol/crdtp/dispatch.h"

+#if BUILDFLAG(IS_WIN)
+#include "base/containers/fixed_flat_set.h"
+#include "chrome/browser/browseros/server/browseros_server_manager.h"
+#endif
+
+#if BUILDFLAG(IS_WIN) && defined(ARCH_CPU_X86_64) && \
+    BUILDFLAG(BROWSEROS_PRODUCT_BROWSEROS)
+#include "chrome/browser/devtools/protocol/python_handler.h"
+#endif
+
 #if BUILDFLAG(IS_CHROMEOS)
 #include "chrome/browser/devtools/protocol/window_manager_handler.h"
 #include "chromeos/dbus/constants/dbus_switches.h"
 #endif

 namespace {
+
+#if BUILDFLAG(IS_WIN)
+// 仅列出 Browser.pdl 中由 BrowserOS 增加的扩展命令。
+constexpr auto kLegacyBrowserOSCommands =
+    base::MakeFixedFlatSet<std::string_view>({
+        "Browser.activateTab",
+        "Browser.activateWindow",
+        "Browser.addTabsToGroup",
+        "Browser.closeTab",
+        "Browser.closeTabGroup",
+        "Browser.closeWindow",
+        "Browser.createTab",
+        "Browser.createTabGroup",
+        "Browser.createWindow",
+        "Browser.duplicateTab",
+        "Browser.getActiveTab",
+        "Browser.getActiveWindow",
+        "Browser.getTabForTarget",
+        "Browser.getTabGroups",
+        "Browser.getTabInfo",
+        "Browser.getTabs",
+        "Browser.getTargetForTab",
+        "Browser.getWindows",
+        "Browser.moveTab",
+        "Browser.moveTabGroup",
+        "Browser.pinTab",
+        "Browser.removeTabsFromGroup",
+        "Browser.setWindowVisibility",
+        "Browser.showTab",
+        "Browser.unpinTab",
+        "Browser.updateTabGroup",
+    });
+#endif

 template <typename Handler>
 bool IsDomainAvailableToUntrustedClient() {
@@ -58,6 +103,22 @@
     content::DevToolsAgentHostClientChannel* channel)
     : dispatcher_(this), client_channel_(channel) {
   content::DevToolsAgentHost* agent_host = channel->GetAgentHost();
+#if BUILDFLAG(IS_WIN)
+  const bool native_mode =
+      browseros::BrowserOSServerManager::UsesNativeHostMode();
+#else
+  constexpr bool native_mode = false;
+#endif
+#if BUILDFLAG(IS_WIN) && defined(ARCH_CPU_X86_64) && \
+    BUILDFLAG(BROWSEROS_PRODUCT_BROWSEROS)
+  // Native 模式跳过旧 Python 执行和临时凭据域的注册。
+  if (!native_mode &&
+      agent_host->GetType() == content::DevToolsAgentHost::kTypeBrowser &&
+      channel->GetClient()->IsTrusted() &&
+      channel->GetClient()->MayReadLocalFiles()) {
+    python_handler_ = std::make_unique<PythonHandler>(&dispatcher_);
+  }
+#endif
   if (agent_host->GetWebContents() &&
       agent_host->GetType() == content::DevToolsAgentHost::kTypePage) {
     if (IsDomainAvailableToUntrustedClient<AdsHandler>() ||
@@ -124,6 +185,19 @@
       channel->GetClient()->IsTrusted()) {
     browser_handler_ =
         std::make_unique<BrowserHandler>(&dispatcher_, agent_host->GetId());
+  }
+  // Native 启动模式下不注册旧的 Profile 书签和历史读写域。
+  if (!native_mode) {
+    if (IsDomainAvailableToUntrustedClient<BookmarksHandler>() ||
+        channel->GetClient()->IsTrusted()) {
+      bookmarks_handler_ =
+          std::make_unique<BookmarksHandler>(&dispatcher_, agent_host->GetId());
+    }
+    if (IsDomainAvailableToUntrustedClient<HistoryHandler>() ||
+        channel->GetClient()->IsTrusted()) {
+      history_handler_ =
+          std::make_unique<HistoryHandler>(&dispatcher_, agent_host->GetId());
+    }
   }
   if (IsDomainAvailableToUntrustedClient<SystemInfoHandler>() ||
       channel->GetClient()->IsTrusted()) {
@@ -172,14 +246,28 @@
       });
   DCHECK(dispatchable.ok());  // Checked by content::DevToolsSession.

-  auto command_uma_id = GetCommandUmaId(std::string_view(
+  const std::string_view command_name(
       reinterpret_cast<const char*>(dispatchable.Method().data()),
-      dispatchable.Method().size()));
+      dispatchable.Method().size());
+  auto command_uma_id = GetCommandUmaId(command_name);
   std::string client_type = client_channel_->GetClient()->GetTypeForMetrics();
   DCHECK(client_type == "DevTools" || client_type == "Extension" ||
          client_type == "RemoteDebugger" || client_type == "Other");
   base::UmaHistogramSparse("DevTools.CDPCommandFrom" + client_type,
                            command_uma_id);
+
+#if BUILDFLAG(IS_WIN)
+  if (kLegacyBrowserOSCommands.contains(command_name) &&
+      browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    const int call_id = dispatchable.CallId();
+    SendProtocolResponse(
+        call_id, crdtp::CreateErrorResponse(
+                     call_id, crdtp::DispatchResponse::ServerError(
+                                  "BrowserOS Browser commands are unavailable "
+                                  "in Native mode")));
+    return;
+  }
+#endif

   dispatcher_.Dispatch(dispatchable);
 }

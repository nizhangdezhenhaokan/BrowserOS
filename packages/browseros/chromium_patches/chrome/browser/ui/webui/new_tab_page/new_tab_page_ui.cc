diff --git a/chrome/browser/ui/webui/new_tab_page/new_tab_page_ui.cc b/chrome/browser/ui/webui/new_tab_page/new_tab_page_ui.cc
index 320b87722b..d52dd547d7 100644
--- a/chrome/browser/ui/webui/new_tab_page/new_tab_page_ui.cc
+++ b/chrome/browser/ui/webui/new_tab_page/new_tab_page_ui.cc
@@ -27,6 +27,7 @@
 #include "chrome/browser/autocomplete/aim_eligibility_service_factory.h"
 #include "chrome/browser/browser_features.h"
 #include "chrome/browser/browser_process.h"
+#include "chrome/browser/browseros/core/browseros_product.h"
 #include "chrome/browser/buildflags.h"
 #include "chrome/browser/contextual_search/contextual_search_service_factory.h"
 #include "chrome/browser/enterprise/util/managed_browser_utils.h"
@@ -221,6 +222,31 @@ content::WebUIDataSource* CreateAndAddNewTabPageUiHtmlSource(
                                   .GoogleBaseURLValue());
   source->AddString("googleBaseUrl", google_base_url.spec());
 
+  // Share the native NTP services and Customize Chrome settings with the
+  // rest of the browser; only the GensideAI product changes presentation.
+  source->AddBoolean("gensideaiBranding", browseros::IsBrowserOSProduct());
+  const bool chinese_locale =
+      g_browser_process->GetApplicationLocale().starts_with("zh");
+  source->AddString("gensideaiTagline",
+                    chinese_locale ? u"从这里开始，探索每一个新可能"
+                                   : u"Start here. Explore new possibilities.");
+  source->AddString("gensideaiShortcutsTitle",
+                    chinese_locale ? u"常用网站" : u"Favorite sites");
+  source->AddString("gensideaiSearchPlaceholder",
+                    chinese_locale ? u"使用 Google 搜索，或者输入网址"
+                                   : u"Search Google or enter a URL");
+  source->AddString("gensideaiSearchLabel",
+                    chinese_locale ? u"Google 搜索" : u"Google Search");
+  source->AddString("gensideaiShortcutDescription",
+                    chinese_locale
+                        ? u"为你经常访问的网站添加一个入口。"
+                        : u"Add a shortcut to a website you visit often.");
+  source->AddString(
+      "gensideaiShortcutNamePlaceholder",
+      chinese_locale ? u"例如：我的工作台" : u"e.g. My workspace");
+  source->AddString("gensideaiShortcutSave",
+                    chinese_locale ? u"保存" : u"Save");
+
   GURL threads_url = google_base_url.Resolve("/search");
   threads_url = net::AppendQueryParameter(threads_url, "udm", kAIMDisplayMode);
   threads_url = net::AppendQueryParameter(

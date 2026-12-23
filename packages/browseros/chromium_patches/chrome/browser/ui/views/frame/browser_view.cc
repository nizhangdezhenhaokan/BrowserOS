diff --git a/chrome/browser/ui/views/frame/browser_view.cc b/chrome/browser/ui/views/frame/browser_view.cc
index 4a2d263f41a9945c146975eb0f42c0dc0c0430d6..a2f484dde5b273be75b6691992c0c90c375caca4 100644
--- a/chrome/browser/ui/views/frame/browser_view.cc
+++ b/chrome/browser/ui/views/frame/browser_view.cc
@@ -43,6 +43,7 @@
 #include "chrome/browser/app_mode/app_mode_utils.h"
 #include "chrome/browser/ash/boca/on_task/on_task_locked_controller.h"
 #include "chrome/browser/browser_process.h"
+#include "chrome/browser/browseros/core/browseros_product.h"
 #include "chrome/browser/browsing_data/browsing_data_important_sites_util.h"
 #include "chrome/browser/desktop_to_mobile_promos/promos_utils.h"
 #include "chrome/browser/devtools/devtools_ui_controller.h"
@@ -155,6 +156,7 @@
 #include "chrome/browser/ui/views/frame/horizontal_tab_strip_region_view.h"
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout.h"
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_delegate_impl.h"
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
 #include "chrome/browser/ui/views/frame/main_background_region_view.h"
 #include "chrome/browser/ui/views/frame/multi_contents_view.h"
 #include "chrome/browser/ui/views/frame/multi_contents_view_delegate.h"
@@ -1136,6 +1138,7 @@ BrowserView::~BrowserView() {
   horizontal_tab_strip_region_view_ = nullptr;
 
   toolbar_ = nullptr;
+  left_sidebar_ = nullptr;
   top_container_separator_ = nullptr;
   find_bar_host_view_ = nullptr;
   infobar_container_ = nullptr;
@@ -4848,6 +4851,12 @@ void BrowserView::AddedToWidget() {
   SetThemeProfileForWindow(GetNativeWindow(), browser_->GetProfile());
 #endif
 
+  if (browseros::IsBrowserOSProduct() && browser_->is_type_normal() &&
+      GetProfile()->IsRegularProfile()) {
+    left_sidebar_ = AddChildViewAt(std::make_unique<LeftSidebarView>(*browser_),
+                                   GetIndexOf(contents_container_).value());
+  }
+
   toolbar_->Init();
 
   if (omnibox::IsWebUIOmniboxInBrowserViewEnabled()) {
@@ -4933,6 +4942,7 @@ void BrowserView::AddedToWidget() {
   layout_views.toolbar = toolbar_;
   layout_views.infobar_container = infobar_container_;
   layout_views.contents_container = contents_container_;
+  layout_views.left_sidebar = left_sidebar_;
   layout_views.multi_contents_view = multi_contents_view_;
   layout_views.side_panel = side_panel_;
   layout_views.top_container_separator = top_container_separator_;

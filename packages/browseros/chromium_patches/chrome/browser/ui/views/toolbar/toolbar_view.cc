diff --git a/chrome/browser/ui/views/toolbar/toolbar_view.cc b/chrome/browser/ui/views/toolbar/toolbar_view.cc
index 5a42610d05b88cc64b534c2e25657e542c0fc286..93f2e31becb6e282ebbf2e7fcc6e110c2e8418b2 100644
--- a/chrome/browser/ui/views/toolbar/toolbar_view.cc
+++ b/chrome/browser/ui/views/toolbar/toolbar_view.cc
@@ -22,6 +22,7 @@
 #include "base/trace_event/trace_event.h"
 #include "build/build_config.h"
 #include "chrome/app/chrome_command_ids.h"
+#include "chrome/app/vector_icons/vector_icons.h"
 #include "chrome/browser/actor/ui/actor_ui_metrics.h"
 #include "chrome/browser/actor/ui/task_list_bubble/actor_task_list_bubble_controller.h"
 #include "chrome/browser/command_updater.h"
@@ -72,6 +73,7 @@
 #include "chrome/browser/ui/views/extensions/extensions_toolbar_desktop.h"
 #include "chrome/browser/ui/views/frame/browser_view.h"
 #include "chrome/browser/ui/views/frame/custom_corners_background.h"
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
 #include "chrome/browser/ui/views/frame/top_container_view.h"
 #include "chrome/browser/ui/views/glic/glic_button_interface.h"
 #include "chrome/browser/ui/views/global_media_controls/media_toolbar_button_contextual_menu.h"
@@ -410,6 +412,13 @@ void ToolbarView::Init() {
 #endif
 
   // Always add children in order from left to right, for accessibility.
+  if (browser_view_->left_sidebar()) {
+    left_sidebar_toggle_ =
+        AddChildView(std::make_unique<ToolbarButton>(base::BindRepeating(
+            &ToolbarView::ToggleLeftSidebar, base::Unretained(this))));
+    left_sidebar_toggle_->SetVectorIcon(kGensideaiSidebarPanelLeftIcon);
+    UpdateLeftSidebarToggle();
+  }
   if (!features::IsWebUIBackForwardButtonEnabled()) {
     back_ = AddChildView(std::make_unique<BackForwardButton>(
         BackForwardButton::Direction::kBack,
@@ -1449,6 +1458,9 @@ void ToolbarView::OnThemeChanged() {
 
   if (display_mode_ == DisplayMode::kNormal) {
     LoadImages();
+    if (left_sidebar_toggle_) {
+      UpdateLeftSidebarToggle();
+    }
   }
 
   SchedulePaint();
@@ -1638,10 +1650,14 @@ void ToolbarView::LayoutCommon() {
       browser_->GetWindow() && (browser_->GetWindow()->IsMaximized() ||
                                 browser_->GetWindow()->IsFullscreen());
   const int margin = extend_buttons_to_edge ? interior_margin.left() : 0;
+  if (left_sidebar_toggle_) {
+    left_sidebar_toggle_->SetLeadingMargin(margin);
+  }
+  const int back_margin = left_sidebar_toggle_ ? 0 : margin;
   if (features::IsWebUIBackForwardButtonEnabled()) {
-    toolbar_webview_->SetBackButtonLeadingMargin(margin);
+    toolbar_webview_->SetBackButtonLeadingMargin(back_margin);
   } else {
-    back_->SetLeadingMargin(margin);
+    back_->SetLeadingMargin(back_margin);
   }
 
   const int trailing_margin =
@@ -1655,6 +1671,31 @@ void ToolbarView::LayoutCommon() {
   // Cast button visibility is controlled externally.
 }
 
+void ToolbarView::ToggleLeftSidebar() {
+  browser_view_->left_sidebar()->Toggle();
+  UpdateLeftSidebarToggle();
+  browser_view_->InvalidateLayout();
+  GetWidget()->OnSizeConstraintsChanged();
+}
+
+void ToolbarView::UpdateLeftSidebarToggle() {
+  const bool expanded = browser_view_->left_sidebar()->expanded();
+  const std::u16string tooltip =
+      expanded ? u"收起左侧功能面板" : u"展开左侧功能面板";
+  left_sidebar_toggle_->SetTooltipText(tooltip);
+  auto& accessibility = left_sidebar_toggle_->GetViewAccessibility();
+  accessibility.SetName(tooltip);
+  if (expanded) {
+    accessibility.SetIsExpanded();
+    left_sidebar_toggle_->SetHighlight(
+        u"", GetColorProvider()->GetColor(
+                 kColorToolbarButtonBackgroundHighlightedDefault));
+  } else {
+    accessibility.SetIsCollapsed();
+    left_sidebar_toggle_->SetHighlight(u"", std::nullopt);
+  }
+}
+
 // AppMenuIconController::Delegate:
 void ToolbarView::UpdateTypeAndSeverity(
     AppMenuIconController::TypeAndSeverity type_and_severity) {

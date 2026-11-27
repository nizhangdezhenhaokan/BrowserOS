diff --git a/chrome/browser/ui/views/toolbar/toolbar_view.h b/chrome/browser/ui/views/toolbar/toolbar_view.h
index c2d82dc622ea6025e90ae7eefa8b8bc893fe122e..9e5f52bb2f098c08c8b624e7f5c0c70c9edf50aa 100644
--- a/chrome/browser/ui/views/toolbar/toolbar_view.h
+++ b/chrome/browser/ui/views/toolbar/toolbar_view.h
@@ -144,6 +144,9 @@ class ToolbarView : public views::AccessiblePaneView,
   bool GetAppMenuFocused() const;
 
   WebUIToolbarWebView* GetWebUIToolbarViewForTesting() override;
+  ToolbarButton* left_sidebar_toggle_for_testing() {
+    return left_sidebar_toggle_;
+  }
 
   OverflowButton* overflow_button() { return overflow_button_; }
 
@@ -274,6 +277,8 @@ class ToolbarView : public views::AccessiblePaneView,
 
   // Logic that must be done on initialization and then on layout.
   void LayoutCommon();
+  void ToggleLeftSidebar();
+  void UpdateLeftSidebarToggle();
 
   // AppMenuIconController::Delegate:
   void UpdateTypeAndSeverity(
@@ -364,6 +369,7 @@ class ToolbarView : public views::AccessiblePaneView,
   // Controls. Most of these can be null, e.g. in popup windows. Only
   // |location_bar_| is guaranteed to exist. These pointers are owned by the
   // view hierarchy.
+  raw_ptr<ToolbarButton> left_sidebar_toggle_ = nullptr;
   raw_ptr<ToolbarButton> back_ = nullptr;
   raw_ptr<ToolbarButton> forward_ = nullptr;
   raw_ptr<ReloadButton> reload_ = nullptr;

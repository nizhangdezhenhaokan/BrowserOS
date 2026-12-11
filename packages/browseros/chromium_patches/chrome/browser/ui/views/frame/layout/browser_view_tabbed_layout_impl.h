diff --git a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
index dbb7ea69a986809574c4d85f8c5af6fb0c93de85..5ecb9db12fe46cd2bd73ea25cab5fae2a00be1b8 100644
--- a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
+++ b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
@@ -66,6 +66,7 @@ class BrowserViewTabbedLayoutImpl : public BrowserViewLayoutImpl {
 
   // Gets the amount of padding to place between
   int GetMinimumGrabHandlePadding() const;
+  int GetLeftSidebarReservedWidth(bool use_target_width = false) const;
 
   // Returns the minimum size of all toolbar-height content except the side
   // panel.

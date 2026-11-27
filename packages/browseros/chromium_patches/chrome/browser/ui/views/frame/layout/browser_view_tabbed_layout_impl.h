diff --git a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
index dbb7ea69a986809574c4d85f8c5af6fb0c93de85..91c5122b4b8699ef420671da137de1f2e62a9819 100644
--- a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
+++ b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
@@ -66,6 +66,7 @@ class BrowserViewTabbedLayoutImpl : public BrowserViewLayoutImpl {
 
   // Gets the amount of padding to place between
   int GetMinimumGrabHandlePadding() const;
+  int GetLeftSidebarReservedWidth() const;
 
   // Returns the minimum size of all toolbar-height content except the side
   // panel.

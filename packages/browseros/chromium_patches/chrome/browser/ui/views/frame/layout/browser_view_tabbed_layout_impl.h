diff --git a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
index dbb7ea69a986809574c4d85f8c5af6fb0c93de85..9fe96fa756dbba74e9d5b8fb0ac7152f72f30d51 100644
--- a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
+++ b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.h
@@ -66,6 +66,7 @@ class BrowserViewTabbedLayoutImpl : public BrowserViewLayoutImpl {
 
   // Gets the amount of padding to place between
   int GetMinimumGrabHandlePadding() const;
+  int GetLeftSidebarWidth() const;
 
   // Returns the minimum size of all toolbar-height content except the side
   // panel.

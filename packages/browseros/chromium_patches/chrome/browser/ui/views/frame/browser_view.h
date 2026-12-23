diff --git a/chrome/browser/ui/views/frame/browser_view.h b/chrome/browser/ui/views/frame/browser_view.h
index c6bcc529f1cc1842be2285fb8b880e00cbde4309..d5527765272eb56b8744ccef24c53fac1f4d16cd 100644
--- a/chrome/browser/ui/views/frame/browser_view.h
+++ b/chrome/browser/ui/views/frame/browser_view.h
@@ -82,6 +82,7 @@ struct DropData;
 class ExclusiveAccessBubbleViews;
 class ExclusiveAccessBubbleViewsContext;
 class InfoBarContainerView;
+class LeftSidebarView;
 class LocationBarView;
 class MultiContentsView;
 class ProjectsPanelView;
@@ -264,6 +265,7 @@ class BrowserView : public BrowserWindow,
 
   views::View* main_shadow_overlay() { return main_shadow_overlay_; }
 
+  LeftSidebarView* left_sidebar() const { return left_sidebar_; }
   SidePanel* side_panel() { return side_panel_; }
 
   MultiContentsView* multi_contents_view() { return multi_contents_view_; }
@@ -1174,6 +1176,7 @@ class BrowserView : public BrowserWindow,
   std::optional<size_t> horizontal_tab_strip_region_insertion_index_;
   // The Toolbar containing the navigation buttons, menus and the address bar.
   raw_ptr<ToolbarView> toolbar_ = nullptr;
+  raw_ptr<LeftSidebarView> left_sidebar_ = nullptr;
 
   // The OverlayView for the widget, which is used to host `top_container_`
   // during immersive reveal.

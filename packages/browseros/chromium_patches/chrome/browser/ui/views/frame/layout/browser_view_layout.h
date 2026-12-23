diff --git a/chrome/browser/ui/views/frame/layout/browser_view_layout.h b/chrome/browser/ui/views/frame/layout/browser_view_layout.h
index 4d5b544dffe675594cfece613564a217ea7c1fba..6c78110c4b7210c7bddc4f6f4814f6bed766b90a 100644
--- a/chrome/browser/ui/views/frame/layout/browser_view_layout.h
+++ b/chrome/browser/ui/views/frame/layout/browser_view_layout.h
@@ -21,6 +21,7 @@ class BrowserViewLayoutDelegate;
 class InfoBarContainerView;
 class MultiContentsView;
 class ProjectsPanelView;
+class LeftSidebarView;
 class SidePanel;
 class TabStrip;
 class HorizontalTabStripRegionView;
@@ -73,6 +74,7 @@ struct BrowserViewLayoutViews {
   raw_ptr<views::View> toolbar = nullptr;
   raw_ptr<InfoBarContainerView> infobar_container = nullptr;
   raw_ptr<views::View> contents_container = nullptr;
+  raw_ptr<LeftSidebarView> left_sidebar = nullptr;
   raw_ptr<MultiContentsView> multi_contents_view = nullptr;
   raw_ptr<SidePanel> side_panel = nullptr;
   raw_ptr<views::View> side_panel_animation_content = nullptr;

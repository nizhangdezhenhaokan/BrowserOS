diff --git a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc
index 67fdce98388217ee031a9f1eb1c187a813a823da..d51144f6d847caa8b4219ea1be5981c124fe5da7 100644
--- a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc
+++ b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc
@@ -29,9 +29,11 @@
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_delegate.h"
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_impl.h"
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_params.h"
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
 #include "chrome/browser/ui/views/frame/main_background_region_view.h"
 #include "chrome/browser/ui/views/frame/multi_contents_view.h"
 #include "chrome/browser/ui/views/frame/shadow_frame_view.h"
+#include "chrome/browser/ui/views/frame/shadow_overlay_view.h"
 #include "chrome/browser/ui/views/frame/vertical_tab_strip_region_view.h"
 #include "chrome/browser/ui/views/infobars/infobar_container_view.h"
 #include "chrome/browser/ui/views/side_panel/side_panel.h"
@@ -54,7 +56,7 @@
 namespace {
 
 // Minimum area next to caption buttons to use as a grab handle.
-constexpr int kVerticalTabsGrabHandleSize = 40;
+constexpr int kVerticalTabsGrabHandleSize = 5;
 
 // Maximum portion of the window a "size-restricted" contents-height side panel
 // can take up. This is not the only limit on side panel size.
@@ -308,6 +310,7 @@ BrowserViewTabbedLayoutImpl::HorizontalLayout
 BrowserViewTabbedLayoutImpl::CalculateHorizontalLayout(
     BrowserLayoutParams& params) const {
   HorizontalLayout layout;
+  const int left_sidebar_width = GetLeftSidebarReservedWidth();
   // Start with some preliminary values.
   layout.force_top_container_to_top =
       layout_data_->tab_strip_type != TabStripType::kHorizontal;
@@ -426,7 +429,7 @@ BrowserViewTabbedLayoutImpl::CalculateHorizontalLayout(
   // Determine how much space is left to allocate.
   int remaining = params.visual_client_area.width() - layout.min_content_width -
                   layout.side_panel_padding - min_vertical_tab_strip_width -
-                  min_side_panel_width;
+                  min_side_panel_width - left_sidebar_width;
 
   // Keep the width of the tabstrip stable when possible; allocate as much space
   // as possible to it (up to its maximum).
@@ -630,6 +633,19 @@ int BrowserViewTabbedLayoutImpl::GetCollapsedVerticalTabStripRelativeTop()
   return std::max(exclusion_height, provisional_toolbar_height);
 }
 
+int BrowserViewTabbedLayoutImpl::GetLeftSidebarReservedWidth(
+    bool use_target_width) const {
+  const auto* sidebar = views().left_sidebar.get();
+  if (!sidebar || !delegate().IsToolbarVisible() ||
+      delegate().GetBrowserWindowState() == WindowState::kFullscreen) {
+    return 0;
+  }
+  if (use_target_width) {
+    return sidebar->expanded() ? LeftSidebarView::kWidth : 0;
+  }
+  return sidebar->GetVisibleWidth();
+}
+
 gfx::Size BrowserViewTabbedLayoutImpl::GetMinimumSize(
     const views::View* host) const {
   auto params = delegate().GetBrowserLayoutParams(/*use_browser_bounds=*/true);
@@ -654,10 +670,14 @@ gfx::Size BrowserViewTabbedLayoutImpl::GetMinimumSize(
 
   // This assumes a horizontal tabstrip. There is also a hard minimum on the
   // width of the browser defined by `kMainBrowserContentsMinimumWidth`.
+  // The window size constraint follows the target rather than each frame.
+  const int sidebar_width =
+      GetLeftSidebarReservedWidth(/*use_target_width=*/true);
   int min_width = vertical_tabstrip_size.width() +
                   std::max({horizontal_tabstrip_size.width(),
-                            side_panel_size.width() + main_area_size.width(),
-                            kMainBrowserContentsMinimumWidth});
+                            side_panel_size.width() + main_area_size.width() +
+                                sidebar_width,
+                            kMainBrowserContentsMinimumWidth + sidebar_width});
 
   // Maybe adjust for additional padding when the side panel is visible.
   if (side_panel_size.width() > 0 && !delegate().IsActiveTabSplit()) {
@@ -899,6 +919,8 @@ BrowserViewTabbedLayoutImpl::CalculateProposedLayout(
     }
   }
 
+  const int sidebar_width = GetLeftSidebarReservedWidth();
+
   // Lay out the main area background.
   ProposedLayout* main_background_layout = nullptr;
   if (IsParentedTo(views().main_background_region, views().browser_view)) {
@@ -919,7 +941,8 @@ BrowserViewTabbedLayoutImpl::CalculateProposedLayout(
       main_background_bounds.Outset(gfx::Outsets::TLBR(1, 0, 0, 0));
     }
     const bool show_main_background =
-        horizontal_layout.has_side_panel() || adjust_for_cracking;
+        horizontal_layout.has_side_panel() || sidebar_width > 0 ||
+        adjust_for_cracking;
     main_background_layout =
         &layout.AddChild(views().main_background_region, main_background_bounds,
                          show_main_background);
@@ -1003,9 +1026,7 @@ BrowserViewTabbedLayoutImpl::CalculateProposedLayout(
     }
   }
 
-  // Lay out the shadow overlay.
-  layout.AddChild(views().main_shadow_overlay, params.visual_client_area,
-                  layout_data_->separator_info.shadow_box);
+  gfx::Rect shadow_bounds = params.visual_client_area;
 
   // Lay out top container. The top container is laid out after the
   // toolbar-height side panel with a horizontal tabstrip if the browser is wide
@@ -1022,6 +1043,47 @@ BrowserViewTabbedLayoutImpl::CalculateProposedLayout(
     params.SetTop(top_container_layout.bounds.bottom());
   }
 
+  if (views().left_sidebar) {
+    gfx::Rect sidebar_bounds;
+    if (sidebar_width > 0) {
+      // The tab strip can also expand over the content area on hover.
+      const int tab_strip_overlap = std::clamp(
+          vertical_tab_strip_bounds.right() - params.visual_client_area.x(), 0,
+          std::max(0, params.visual_client_area.width() - sidebar_width));
+      params.InsetHorizontal(tab_strip_overlap, /*leading=*/true);
+      sidebar_bounds = gfx::Rect(
+          params.visual_client_area.origin(),
+          gfx::Size(sidebar_width, params.visual_client_area.height()));
+      const int sidebar_padding =
+          GetLayoutConstant(LayoutConstant::kSidePanelInset);
+      // Pad the sidebar itself so toggling it leaves the page height unchanged.
+      sidebar_bounds.Inset(gfx::Insets::TLBR(
+          params.visual_client_area.y() == shadow_bounds.y()
+              ? std::max(0, sidebar_padding - shadow_overlay_insets.top())
+              : sidebar_padding,
+          0, std::max(0, sidebar_padding - shadow_overlay_insets.bottom()), 0));
+      params.InsetHorizontal(sidebar_width, /*leading=*/true);
+      InsetHorizontal(
+          unclipped_contents_region,
+          std::max(sidebar_width, params.visual_client_area.x() -
+                                      unclipped_contents_region.x()),
+          /*leading=*/true);
+      shadow_bounds = params.visual_client_area;
+    }
+    layout.AddChild(views().left_sidebar, sidebar_bounds, sidebar_width > 0);
+  }
+
+  // Split panes already draw their own outlines.
+  const bool show_sidebar_border =
+      sidebar_width > 0 && !horizontal_layout.is_split_view;
+  if (auto* overlay =
+          views::AsViewClass<ShadowOverlayView>(views().main_shadow_overlay)) {
+    overlay->SetShowContentBorder(show_sidebar_border);
+  }
+  layout.AddChild(
+      views().main_shadow_overlay, shadow_bounds,
+      show_sidebar_border || layout_data_->separator_info.shadow_box);
+
   // Lay out infobar container.
   const bool infobar_visible = delegate().IsInfobarVisible();
   if (IsParentedTo(views().infobar_container, views().browser_view)) {
@@ -1084,7 +1146,8 @@ BrowserViewTabbedLayoutImpl::CalculateProposedLayout(
   // bounds. This is to make optimizations during animations e.g. avoid
   // repositioning status bubble.
   views().multi_contents_view->SetIsAnimatingContent(
-      side_panel_is_animating || vertical_tab_strip_animation.current_motion);
+      side_panel_is_animating || vertical_tab_strip_animation.current_motion ||
+      (views().left_sidebar && views().left_sidebar->IsAnimating()));
 
   // Lay out contents container. The contents container contains the multi-
   // contents view when multi-contents are enabled. The checks here are to

diff --git a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc
index 67fdce98388217ee031a9f1eb1c187a813a823da..f9535867428af053815a08f0022e6fe988ce0ebc 100644
--- a/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc
+++ b/chrome/browser/ui/views/frame/layout/browser_view_tabbed_layout_impl.cc
@@ -29,6 +29,7 @@
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_delegate.h"
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_impl.h"
 #include "chrome/browser/ui/views/frame/layout/browser_view_layout_params.h"
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
 #include "chrome/browser/ui/views/frame/main_background_region_view.h"
 #include "chrome/browser/ui/views/frame/multi_contents_view.h"
 #include "chrome/browser/ui/views/frame/shadow_frame_view.h"
@@ -54,7 +55,7 @@
 namespace {
 
 // Minimum area next to caption buttons to use as a grab handle.
-constexpr int kVerticalTabsGrabHandleSize = 40;
+constexpr int kVerticalTabsGrabHandleSize = 5;
 
 // Maximum portion of the window a "size-restricted" contents-height side panel
 // can take up. This is not the only limit on side panel size.
@@ -308,6 +309,7 @@ BrowserViewTabbedLayoutImpl::HorizontalLayout
 BrowserViewTabbedLayoutImpl::CalculateHorizontalLayout(
     BrowserLayoutParams& params) const {
   HorizontalLayout layout;
+  const int left_sidebar_width = GetLeftSidebarWidth();
   // Start with some preliminary values.
   layout.force_top_container_to_top =
       layout_data_->tab_strip_type != TabStripType::kHorizontal;
@@ -426,7 +428,7 @@ BrowserViewTabbedLayoutImpl::CalculateHorizontalLayout(
   // Determine how much space is left to allocate.
   int remaining = params.visual_client_area.width() - layout.min_content_width -
                   layout.side_panel_padding - min_vertical_tab_strip_width -
-                  min_side_panel_width;
+                  min_side_panel_width - left_sidebar_width;
 
   // Keep the width of the tabstrip stable when possible; allocate as much space
   // as possible to it (up to its maximum).
@@ -630,6 +632,15 @@ int BrowserViewTabbedLayoutImpl::GetCollapsedVerticalTabStripRelativeTop()
   return std::max(exclusion_height, provisional_toolbar_height);
 }
 
+int BrowserViewTabbedLayoutImpl::GetLeftSidebarWidth() const {
+  if (!views().left_sidebar || !views().left_sidebar->expanded() ||
+      !delegate().IsToolbarVisible() ||
+      delegate().GetBrowserWindowState() == WindowState::kFullscreen) {
+    return 0;
+  }
+  return LeftSidebarView::kWidth;
+}
+
 gfx::Size BrowserViewTabbedLayoutImpl::GetMinimumSize(
     const views::View* host) const {
   auto params = delegate().GetBrowserLayoutParams(/*use_browser_bounds=*/true);
@@ -654,10 +665,12 @@ gfx::Size BrowserViewTabbedLayoutImpl::GetMinimumSize(
 
   // This assumes a horizontal tabstrip. There is also a hard minimum on the
   // width of the browser defined by `kMainBrowserContentsMinimumWidth`.
+  const int sidebar_width = GetLeftSidebarWidth();
   int min_width = vertical_tabstrip_size.width() +
                   std::max({horizontal_tabstrip_size.width(),
-                            side_panel_size.width() + main_area_size.width(),
-                            kMainBrowserContentsMinimumWidth});
+                            side_panel_size.width() + main_area_size.width() +
+                                sidebar_width,
+                            kMainBrowserContentsMinimumWidth + sidebar_width});
 
   // Maybe adjust for additional padding when the side panel is visible.
   if (side_panel_size.width() > 0 && !delegate().IsActiveTabSplit()) {
@@ -1022,6 +1035,28 @@ BrowserViewTabbedLayoutImpl::CalculateProposedLayout(
     params.SetTop(top_container_layout.bounds.bottom());
   }
 
+  if (views().left_sidebar) {
+    const int sidebar_width = GetLeftSidebarWidth();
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
+      params.InsetHorizontal(sidebar_width, /*leading=*/true);
+      InsetHorizontal(
+          unclipped_contents_region,
+          std::max(sidebar_width,
+                   sidebar_bounds.right() - unclipped_contents_region.x()),
+          /*leading=*/true);
+    }
+    layout.AddChild(views().left_sidebar, sidebar_bounds, sidebar_width > 0);
+  }
+
   // Lay out infobar container.
   const bool infobar_visible = delegate().IsInfobarVisible();
   if (IsParentedTo(views().infobar_container, views().browser_view)) {

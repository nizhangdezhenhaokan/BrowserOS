diff --git a/chrome/browser/ui/views/frame/shadow_overlay_view.cc b/chrome/browser/ui/views/frame/shadow_overlay_view.cc
index ae298173c250c8d45edf01d8dd51354d0eb40f81..b2d102039cd84f514cddf4a289552d37b8ebc77c 100644
--- a/chrome/browser/ui/views/frame/shadow_overlay_view.cc
+++ b/chrome/browser/ui/views/frame/shadow_overlay_view.cc
@@ -13,6 +13,7 @@
 #include "chrome/browser/ui/color/chrome_color_id.h"
 #include "chrome/browser/ui/views/animations/side_panel_animations.h"
 #include "chrome/browser/ui/views/frame/browser_view.h"
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
 #include "chrome/browser/ui/views/frame/shadow_frame_view.h"
 #include "chrome/browser/ui/views/frame/themed_background.h"
 #include "chrome/browser/ui/views/side_panel/side_panel.h"
@@ -270,6 +271,10 @@ views::ProposedLayout ShadowOverlayView::CalculateProposedLayout(
 }
 
 double ShadowOverlayView::GetShadowValue() const {
+  if (browser_view_->IsToolbarVisible() && browser_view_->left_sidebar() &&
+      browser_view_->left_sidebar()->expanded()) {
+    return 1.0;
+  }
   // Get the current animation value (if any).
   const auto animation_value =
       BrowserAnimationController::From(browser_view_->browser())

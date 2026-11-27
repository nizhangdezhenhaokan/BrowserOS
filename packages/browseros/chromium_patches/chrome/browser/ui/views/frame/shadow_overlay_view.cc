diff --git a/chrome/browser/ui/views/frame/shadow_overlay_view.cc b/chrome/browser/ui/views/frame/shadow_overlay_view.cc
index ae298173c250c8d45edf01d8dd51354d0eb40f81..1da537beeb9b963ff209c4fc2527e551b4f847d7 100644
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
@@ -22,6 +23,8 @@
 #include "ui/compositor/layer.h"
 #include "ui/gfx/color_utils.h"
 #include "ui/gfx/geometry/rounded_corners_f.h"
+#include "ui/views/border.h"
+#include "ui/views/controls/separator.h"
 #include "ui/views/layout/delegating_layout_manager.h"
 #include "ui/views/layout/layout_provider.h"
 #include "ui/views/layout/proposed_layout.h"
@@ -205,11 +208,7 @@ ShadowOverlayView::~ShadowOverlayView() = default;
 
 void ShadowOverlayView::VisibilityChanged(View* starting_from, bool visible) {
   if (starting_from == this) {
-    shadow_box_->SetShadowVisible(visible);
-
-    // Ensure the opacity matches the current animation value in cases where the
-    // panel should not animate but is open such as swapping between tabs.
-    shadow_box_->SetShadowOpacity(GetShadowValue());
+    UpdateFrameAppearance();
   }
 }
 
@@ -218,6 +217,11 @@ void ShadowOverlayView::AddedToWidget() {
       GetLayoutProvider()->GetCornerRadiusMetric(views::Emphasis::kHigh));
 }
 
+void ShadowOverlayView::Layout(PassKey) {
+  UpdateFrameAppearance();
+  LayoutSuperclass<views::View>(this);
+}
+
 views::ProposedLayout ShadowOverlayView::CalculateProposedLayout(
     const views::SizeBounds& size_bounds) const {
   const int corner_radius =
@@ -269,6 +273,22 @@ views::ProposedLayout ShadowOverlayView::CalculateProposedLayout(
   return layout;
 }
 
+void ShadowOverlayView::UpdateFrameAppearance() {
+  const auto* sidebar = browser_view_->left_sidebar();
+  const bool show_border = sidebar && sidebar->GetVisible();
+  if (show_border != (shadow_box_->GetBorder() != nullptr)) {
+    shadow_box_->SetBorder(show_border
+                               ? views::CreateRoundedRectBorder(
+                                     views::Separator::kThickness,
+                                     GetLayoutProvider()->GetCornerRadiusMetric(
+                                         views::Emphasis::kHigh),
+                                     kColorToolbarSeparator)
+                               : nullptr);
+  }
+  shadow_box_->SetShadowVisible(GetVisible() && !show_border);
+  shadow_box_->SetShadowOpacity(GetShadowValue());
+}
+
 double ShadowOverlayView::GetShadowValue() const {
   // Get the current animation value (if any).
   const auto animation_value =

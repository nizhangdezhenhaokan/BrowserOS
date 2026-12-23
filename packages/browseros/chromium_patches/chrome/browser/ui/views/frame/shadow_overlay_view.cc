diff --git a/chrome/browser/ui/views/frame/shadow_overlay_view.cc b/chrome/browser/ui/views/frame/shadow_overlay_view.cc
index ae298173c250c8d45edf01d8dd51354d0eb40f81..4b9d42462f3013c6c238d0e7179b6149b5676536 100644
--- a/chrome/browser/ui/views/frame/shadow_overlay_view.cc
+++ b/chrome/browser/ui/views/frame/shadow_overlay_view.cc
@@ -22,6 +22,8 @@
 #include "ui/compositor/layer.h"
 #include "ui/gfx/color_utils.h"
 #include "ui/gfx/geometry/rounded_corners_f.h"
+#include "ui/views/border.h"
+#include "ui/views/controls/separator.h"
 #include "ui/views/layout/delegating_layout_manager.h"
 #include "ui/views/layout/layout_provider.h"
 #include "ui/views/layout/proposed_layout.h"
@@ -205,11 +207,7 @@ ShadowOverlayView::~ShadowOverlayView() = default;
 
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
 
@@ -269,6 +267,26 @@ views::ProposedLayout ShadowOverlayView::CalculateProposedLayout(
   return layout;
 }
 
+void ShadowOverlayView::SetShowContentBorder(bool show_border) {
+  if (show_border == (shadow_box_->GetBorder() != nullptr)) {
+    return;
+  }
+
+  const int corner_radius =
+      GetLayoutProvider()->GetCornerRadiusMetric(views::Emphasis::kHigh);
+  shadow_box_->SetBorder(show_border
+                             ? views::CreateRoundedRectBorder(
+                                   views::Separator::kThickness, corner_radius,
+                                   kColorToolbarSeparator)
+                             : nullptr);
+  UpdateFrameAppearance();
+}
+
+void ShadowOverlayView::UpdateFrameAppearance() {
+  shadow_box_->SetShadowVisible(GetVisible() && !shadow_box_->GetBorder());
+  shadow_box_->SetShadowOpacity(GetShadowValue());
+}
+
 double ShadowOverlayView::GetShadowValue() const {
   // Get the current animation value (if any).
   const auto animation_value =

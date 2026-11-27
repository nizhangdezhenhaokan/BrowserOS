diff --git a/chrome/browser/ui/views/frame/shadow_overlay_view.h b/chrome/browser/ui/views/frame/shadow_overlay_view.h
index 2231fd0b37944f19358db0aa2f7845f839d71f61..425051005ba450cb73c0781390f05f33a7bcdcaa 100644
--- a/chrome/browser/ui/views/frame/shadow_overlay_view.h
+++ b/chrome/browser/ui/views/frame/shadow_overlay_view.h
@@ -31,6 +31,7 @@ class ShadowOverlayView : public views::View, public views::LayoutDelegate {
   // views::View:
   void VisibilityChanged(View* starting_from, bool visible) override;
   void AddedToWidget() override;
+  void Layout(PassKey) override;
 
   // views::LayoutDelegate:
   views::ProposedLayout CalculateProposedLayout(
@@ -39,6 +40,7 @@ class ShadowOverlayView : public views::View, public views::LayoutDelegate {
   void OnAnimationProgressed(const BrowserAnimationController* controller,
                              BrowserAnimationUpdate status);
 
+  void UpdateFrameAppearance();
   double GetShadowValue() const;
 
   raw_ref<BrowserView> browser_view_;

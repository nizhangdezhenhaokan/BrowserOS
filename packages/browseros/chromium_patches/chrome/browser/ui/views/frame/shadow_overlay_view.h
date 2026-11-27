diff --git a/chrome/browser/ui/views/frame/shadow_overlay_view.h b/chrome/browser/ui/views/frame/shadow_overlay_view.h
index 2231fd0b37944f19358db0aa2f7845f839d71f61..7031d78afd3ebd43e24753bcadb1e343c0aafed0 100644
--- a/chrome/browser/ui/views/frame/shadow_overlay_view.h
+++ b/chrome/browser/ui/views/frame/shadow_overlay_view.h
@@ -25,6 +25,8 @@ class ShadowOverlayView : public views::View, public views::LayoutDelegate {
   explicit ShadowOverlayView(BrowserView& browser_view);
   ~ShadowOverlayView() override;
 
+  void SetShowContentBorder(bool show_border);
+
   class CornerView;
 
  private:
@@ -39,6 +41,7 @@ class ShadowOverlayView : public views::View, public views::LayoutDelegate {
   void OnAnimationProgressed(const BrowserAnimationController* controller,
                              BrowserAnimationUpdate status);
 
+  void UpdateFrameAppearance();
   double GetShadowValue() const;
 
   raw_ref<BrowserView> browser_view_;

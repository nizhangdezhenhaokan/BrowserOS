diff --git a/extensions/browser/api/guest_view/web_view/web_view_internal_api.h b/extensions/browser/api/guest_view/web_view/web_view_internal_api.h
index a41a5e1500..b71063363b 100644
--- a/extensions/browser/api/guest_view/web_view/web_view_internal_api.h
+++ b/extensions/browser/api/guest_view/web_view/web_view_internal_api.h
@@ -516,6 +516,17 @@ class WebViewInternalStopFunction : public WebViewInternalExtensionFunction {
   ResponseAction Run() override;
 };
 
+class WebViewInternalSetRecorderPasswordSavingFunction
+    : public WebViewInternalExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("webViewInternal.setRecorderPasswordSaving",
+                             WEBVIEWINTERNAL_SETRECORDERPASSWORDSAVING)
+
+ protected:
+  ~WebViewInternalSetRecorderPasswordSavingFunction() override = default;
+  ResponseAction Run() override;
+};
+
 class WebViewInternalSetAudioMutedFunction
     : public WebViewInternalExtensionFunction {
  public:

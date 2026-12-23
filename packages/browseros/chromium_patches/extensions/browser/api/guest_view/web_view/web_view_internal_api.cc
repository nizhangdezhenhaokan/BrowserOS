diff --git a/extensions/browser/api/guest_view/web_view/web_view_internal_api.cc b/extensions/browser/api/guest_view/web_view/web_view_internal_api.cc
index 8b04468771..6932832b1d 100644
--- a/extensions/browser/api/guest_view/web_view/web_view_internal_api.cc
+++ b/extensions/browser/api/guest_view/web_view/web_view_internal_api.cc
@@ -1064,6 +1064,19 @@ ExtensionFunction::ResponseAction WebViewInternalStopFunction::Run() {
   return RespondNow(NoArguments());
 }
 
+ExtensionFunction::ResponseAction
+WebViewInternalSetRecorderPasswordSavingFunction::Run() {
+  auto params =
+      web_view_internal::SetRecorderPasswordSaving::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  auto& guest = GetGuest();
+  if (render_frame_host() != guest.owner_rfh()) {
+    return RespondNow(Error("Only the guest owner can change recording state."));
+  }
+  guest.SetRecorderPasswordSaving(params->enabled);
+  return RespondNow(NoArguments());
+}
+
 WebViewInternalSetAudioMutedFunction::WebViewInternalSetAudioMutedFunction() =
     default;
 

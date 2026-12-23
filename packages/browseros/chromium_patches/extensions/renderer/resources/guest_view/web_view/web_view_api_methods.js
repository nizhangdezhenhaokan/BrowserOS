diff --git a/extensions/renderer/resources/guest_view/web_view/web_view_api_methods.js b/extensions/renderer/resources/guest_view/web_view/web_view_api_methods.js
index 890f539452..4b5586bd5e 100644
--- a/extensions/renderer/resources/guest_view/web_view/web_view_api_methods.js
+++ b/extensions/renderer/resources/guest_view/web_view/web_view_api_methods.js
@@ -82,6 +82,9 @@ var WEB_VIEW_API_METHODS = [
   // Set audio mute.
   'setAudioMuted',
 
+  // Enable native password saving for this recording guest.
+  'setRecorderPasswordSaving',
+
   // Set spatial navigation state.
   'setSpatialNavigationEnabled',
 

diff --git a/extensions/browser/guest_view/web_view/web_view_guest.h b/extensions/browser/guest_view/web_view/web_view_guest.h
index 45827d11ed..86be6cc061 100644
--- a/extensions/browser/guest_view/web_view/web_view_guest.h
+++ b/extensions/browser/guest_view/web_view/web_view_guest.h
@@ -11,8 +11,10 @@
 #include <memory>
 #include <optional>
 #include <string>
+#include <utility>
 #include <vector>
 
+#include "base/functional/callback.h"
 #include "base/values.h"
 #include "components/guest_view/browser/guest_view.h"
 #include "content/public/browser/javascript_dialog_manager.h"
@@ -111,6 +113,15 @@ class WebViewGuest : public guest_view::GuestView<WebViewGuest> {
 
   // Sets the audio muted state of the guest.
   void SetAudioMuted(bool mute);
+  void SetRecorderPasswordSavingCallback(
+      base::RepeatingCallback<void(bool)> callback) {
+    recorder_password_saving_ = std::move(callback);
+  }
+  void SetRecorderPasswordSaving(bool enabled) {
+    if (recorder_password_saving_) {
+      recorder_password_saving_.Run(enabled);
+    }
+  }
   bool IsAudioMuted();
 
   // Begin or continue a find request.
@@ -403,6 +414,9 @@ class WebViewGuest : public guest_view::GuestView<WebViewGuest> {
   // Stores whether the guest has been muted by the webview.setAudioMuted API.
   bool is_audio_muted_ = false;
 
+  // Installed only by the trusted recorder embedder.
+  base::RepeatingCallback<void(bool)> recorder_password_saving_;
+
   // Handles the JavaScript dialog requests.
   JavaScriptDialogHelper javascript_dialog_helper_;
 

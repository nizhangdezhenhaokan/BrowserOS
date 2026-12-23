diff --git a/chrome/browser/password_manager/chrome_password_manager_client.cc b/chrome/browser/password_manager/chrome_password_manager_client.cc
index 6fa848069b..41e78338d6 100644
--- a/chrome/browser/password_manager/chrome_password_manager_client.cc
+++ b/chrome/browser/password_manager/chrome_password_manager_client.cc
@@ -256,7 +256,7 @@ void ChromePasswordManagerClient::BindPasswordGenerationDriver(
     return;
   }
   auto* tab_helper = ChromePasswordManagerClient::FromWebContents(web_contents);
-  if (!tab_helper) {
+  if (!tab_helper || tab_helper->IsPasswordSavingOnly()) {
     return;
   }
   tab_helper->password_generation_driver_receivers_.Bind(rfh,
@@ -279,7 +279,10 @@ bool ChromePasswordManagerClient::IsSavingAndFillingEnabled(
   return settings_service &&
          settings_service->IsSettingEnabled(
              PasswordManagerSetting::kOfferToSavePasswords) &&
-         !IsOffTheRecord() && IsFillingEnabled(origin, url);
+         !IsOffTheRecord() &&
+         (IsPasswordSavingOnly()
+              ? ChromePasswordManagerClient::IsFillingEnabled(origin, url)
+              : IsFillingEnabled(origin, url));
 }
 
 bool ChromePasswordManagerClient::IsFillingEnabled(
@@ -1868,10 +1871,13 @@ ChromePasswordManagerClient::ChromePasswordManagerClient(
       helper_(this) {
   ContentPasswordManagerDriverFactory::CreateForWebContents(web_contents, this);
 
-  autofill_managers_observation_.Observe(
-      autofill::ContentAutofillClient::FromWebContents(web_contents),
-      autofill::ScopedAutofillManagersObservation::InitializationPolicy::
-          kObservePreexistingManagers);
+  if (auto* autofill_client =
+          autofill::ContentAutofillClient::FromWebContents(web_contents)) {
+    autofill_managers_observation_.Observe(
+        autofill_client,
+        autofill::ScopedAutofillManagersObservation::InitializationPolicy::
+            kObservePreexistingManagers);
+  }
 }
 
 void ChromePasswordManagerClient::PrimaryPageChanged(content::Page& page) {

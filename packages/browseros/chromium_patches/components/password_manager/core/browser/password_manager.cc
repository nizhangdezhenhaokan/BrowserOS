diff --git a/components/password_manager/core/browser/password_manager.cc b/components/password_manager/core/browser/password_manager.cc
index 1c10a9c04c..d061fa76f3 100644
--- a/components/password_manager/core/browser/password_manager.cc
+++ b/components/password_manager/core/browser/password_manager.cc
@@ -836,6 +836,9 @@ void PasswordManager::RemoveObserver(Observer* observer) {
 void PasswordManager::DropFormManagers() {
   ResetFormsAndPredictionsCache();
   owned_submitted_form_manager_.reset();
+  if (client_->IsPasswordSavingOnly()) {
+    possible_usernames_.Clear();
+  }
 }
 
 base::span<const StoredCredential> PasswordManager::GetBestMatches(
@@ -980,6 +983,12 @@ void PasswordManager::OnUserModifiedNonPasswordField(
     bool autocomplete_attribute_has_username,
     bool is_likely_otp) {
   // |driver| might be empty on iOS or in tests.
+  if (client_->IsPasswordSavingOnly() &&
+      (!driver || !client_->IsSavingAndFillingEnabled(
+                      driver->GetLastCommittedOrigin(),
+                      driver->GetLastCommittedURL()))) {
+    return;
+  }
   DriverId driver_id = driver ? driver->GetId() : DriverId();
 
   // Add user modified text field as a username candidate outside of the
@@ -1160,7 +1169,9 @@ PasswordFormManager* PasswordManager::CreateFormManager(
     PasswordManagerDriver& driver,
     const autofill::FormData& form) {
   url::Origin origin = driver.GetLastCommittedOrigin();
-  if (!client_->IsFillingEnabled(origin, form.url())) {
+  if (client_->IsPasswordSavingOnly()
+          ? !client_->IsSavingAndFillingEnabled(origin, form.url())
+          : !client_->IsFillingEnabled(origin, form.url())) {
     return nullptr;
   }
 
@@ -1715,7 +1726,8 @@ void PasswordManager::OnLoginSuccessful() {
     return;
   }
 
-  if (ShouldPromptUserToSavePassword(*submitted_manager)) {
+  if (client_->IsPasswordSavingOnly() ||
+      ShouldPromptUserToSavePassword(*submitted_manager)) {
     if (logger) {
       logger->LogMessage(Logger::STRING_DECISION_ASK);
     }

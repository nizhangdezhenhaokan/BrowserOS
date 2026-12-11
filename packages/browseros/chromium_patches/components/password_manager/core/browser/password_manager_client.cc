diff --git a/components/password_manager/core/browser/password_manager_client.cc b/components/password_manager/core/browser/password_manager_client.cc
index 1c9e5b4ea1..45f6e54ec4 100644
--- a/components/password_manager/core/browser/password_manager_client.cc
+++ b/components/password_manager/core/browser/password_manager_client.cc
@@ -32,6 +32,10 @@ bool PasswordManagerClient::IsSavingAndFillingEnabled(
   return true;
 }
 
+bool PasswordManagerClient::IsPasswordSavingOnly() const {
+  return false;
+}
+
 bool PasswordManagerClient::IsFillingEnabled(const url::Origin& origin) const {
   return IsFillingEnabled(origin, std::nullopt);
 }

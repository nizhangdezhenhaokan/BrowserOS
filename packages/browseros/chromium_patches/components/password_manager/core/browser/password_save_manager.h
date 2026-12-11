diff --git a/components/password_manager/core/browser/password_save_manager.h b/components/password_manager/core/browser/password_save_manager.h
index 9531b11b46..69ac654399 100644
--- a/components/password_manager/core/browser/password_save_manager.h
+++ b/components/password_manager/core/browser/password_save_manager.h
@@ -50,6 +50,7 @@ class PasswordSaveManager {
                     VotesUploader* votes_uploader) = 0;
 
   virtual const PasswordForm& GetPendingCredentials() const = 0;
+  virtual void SetPendingNote(const std::u16string& note) = 0;
 
   virtual const std::u16string& GetGeneratedPassword() const = 0;
 

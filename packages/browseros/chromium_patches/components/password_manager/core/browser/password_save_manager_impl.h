diff --git a/components/password_manager/core/browser/password_save_manager_impl.h b/components/password_manager/core/browser/password_save_manager_impl.h
index 6261b3ab3c..615ae863d9 100644
--- a/components/password_manager/core/browser/password_save_manager_impl.h
+++ b/components/password_manager/core/browser/password_save_manager_impl.h
@@ -56,6 +56,7 @@ class PasswordSaveManagerImpl : public PasswordSaveManager {
   ~PasswordSaveManagerImpl() override;
 
   const PasswordForm& GetPendingCredentials() const override;
+  void SetPendingNote(const std::u16string& note) override;
   const std::u16string& GetGeneratedPassword() const override;
   FormSaver* GetProfileStoreFormSaverForTesting() const override;
 

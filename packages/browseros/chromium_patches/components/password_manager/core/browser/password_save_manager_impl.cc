diff --git a/components/password_manager/core/browser/password_save_manager_impl.cc b/components/password_manager/core/browser/password_save_manager_impl.cc
index d2e47d0a9f..2a2a13cdb2 100644
--- a/components/password_manager/core/browser/password_save_manager_impl.cc
+++ b/components/password_manager/core/browser/password_save_manager_impl.cc
@@ -363,6 +363,10 @@ PasswordSaveManagerImpl::PasswordSaveManagerImpl(
 
 PasswordSaveManagerImpl::~PasswordSaveManagerImpl() = default;
 
+void PasswordSaveManagerImpl::SetPendingNote(const std::u16string& note) {
+  pending_credentials_.SetNoteWithEmptyUniqueDisplayName(note);
+}
+
 const PasswordForm& PasswordSaveManagerImpl::GetPendingCredentials() const {
   return pending_credentials_;
 }

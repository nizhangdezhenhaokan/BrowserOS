diff --git a/components/password_manager/core/browser/password_generation_manager.cc b/components/password_manager/core/browser/password_generation_manager.cc
index 9214defde9..913397d622 100644
--- a/components/password_manager/core/browser/password_generation_manager.cc
+++ b/components/password_manager/core/browser/password_generation_manager.cc
@@ -66,6 +66,7 @@ class PasswordDataForUI : public PasswordFormManagerForUI {
   bool IsBlocklisted() const override;
   bool IsFetchCompleted() const override;
   bool IsMovableToAccountStore() const override;
+  void SaveWithNote(const std::u16string& note) override;
   void Save() override;
   bool IsUpdateAffectingPasswordsStoredInTheGoogleAccount() const override;
   void OnUpdateUsernameFromPrompt(const std::u16string& new_username) override;
@@ -165,6 +166,11 @@ void PasswordDataForUI::Save() {
   bubble_interaction_cb_.Run(true, pending_form_);
 }
 
+void PasswordDataForUI::SaveWithNote(const std::u16string& note) {
+  pending_form_.SetNoteWithEmptyUniqueDisplayName(note);
+  Save();
+}
+
 bool PasswordDataForUI::IsUpdateAffectingPasswordsStoredInTheGoogleAccount()
     const {
   // Generated passwords are always in the Google Account.

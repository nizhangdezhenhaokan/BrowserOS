diff --git a/components/password_manager/core/browser/password_form_manager.cc b/components/password_manager/core/browser/password_form_manager.cc
index fc1349191b..c469fbff18 100644
--- a/components/password_manager/core/browser/password_form_manager.cc
+++ b/components/password_manager/core/browser/password_form_manager.cc
@@ -495,6 +495,12 @@ bool PasswordFormManager::IsMovableToAccountStore() const {
                                          username);
 }
 
+void PasswordFormManager::SaveWithNote(const std::u16string& note) {
+  CHECK(IsFetchCompleted());
+  password_save_manager_->SetPendingNote(note);
+  Save();
+}
+
 void PasswordFormManager::Save() {
   if (form_fetcher_->GetState() == FormFetcher::State::WAITING) {
     should_schedule_save_for_later_ = true;
@@ -976,7 +982,7 @@ void PasswordFormManager::OnFetchCompleted() {
     CreatePendingCredentials();
   }
 
-  if (allow_filling_upon_fetching_) {
+  if (allow_filling_upon_fetching_ && !client_->IsPasswordSavingOnly()) {
     if (IsHttpAuth()) {
       // No server prediction for http auth, so no need to wait.
       FillHttpAuth();
@@ -1198,7 +1204,7 @@ void PasswordFormManager::Fill() {
 }
 
 void PasswordFormManager::FillNow() {
-  if (!allow_filling_upon_fetching_) {
+  if (!allow_filling_upon_fetching_ || client_->IsPasswordSavingOnly()) {
     return;
   }
 

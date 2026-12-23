diff --git a/components/password_manager/core/browser/password_form_manager_unittest.cc b/components/password_manager/core/browser/password_form_manager_unittest.cc
index bdd9e96bc5..05c7ff0814 100644
--- a/components/password_manager/core/browser/password_form_manager_unittest.cc
+++ b/components/password_manager/core/browser/password_form_manager_unittest.cc
@@ -218,6 +218,7 @@ class MockPasswordManagerDriver : public StubPasswordManagerDriver {
 
 class MockPasswordManagerClient : public StubPasswordManagerClient {
  public:
+  MOCK_METHOD(bool, IsPasswordSavingOnly, (), (const, override));
   MOCK_METHOD(bool,
               IsSavingAndFillingEnabled,
               (const url::Origin&, base::optional_ref<const GURL>),
@@ -1325,6 +1326,30 @@ TEST_P(PasswordFormManagerTest, IsEqualToObservedFormFalse) {
 
 // Tests that when credentials with a new username (i.e. not saved yet) is
 // successfully submitted, then they are saved correctly.
+TEST_P(PasswordFormManagerTest, SaveOnlyGuestStoresSubmittedLoginAndNote) {
+  ON_CALL(client_, IsPasswordSavingOnly()).WillByDefault(Return(true));
+  EXPECT_CALL(driver_, PropagateFillDataOnParsingCompletion).Times(0);
+  SetNonFederatedAndNotifyFetchCompleted({saved_match_});
+  form_manager_->Fill();
+  task_environment_.FastForwardUntilNoTasksRemain();
+
+  FormData login = observed_form_;
+  test_api(login).field(kUsernameFieldIndex).set_value(u"recorder-test-user");
+  test_api(login).field(kPasswordFieldIndex).set_value(u"fixture-password");
+  ASSERT_TRUE(form_manager_->ProvisionallySave(login, &driver_,
+                                               possible_usernames_));
+
+  PasswordForm saved;
+  EXPECT_CALL(MockFormSaver::Get(form_manager_.get()), Save(_, _, _))
+      .WillOnce(testing::SaveArg<0>(&saved));
+  form_manager_->SaveWithNote(u"Choose tenant B before signing in");
+  EXPECT_EQ(login.url(), saved.url);
+  EXPECT_EQ(u"recorder-test-user", saved.username_value);
+  EXPECT_EQ(u"fixture-password", saved.password_value);
+  EXPECT_EQ(u"Choose tenant B before signing in",
+            saved.GetNoteWithEmptyUniqueDisplayName());
+}
+
 TEST_P(PasswordFormManagerTest, SaveNewCredentials) {
   ukm::TestAutoSetUkmRecorder test_ukm_recorder;
   SetNonFederatedAndNotifyFetchCompleted({saved_match_});
@@ -4967,6 +4992,7 @@ INSTANTIATE_TEST_SUITE_P(All, PasswordFormManagerTest, testing::Bool());
 
 class MockPasswordSaveManager : public PasswordSaveManager {
  public:
+  MOCK_METHOD(void, SetPendingNote, (const std::u16string&), (override));
   MockPasswordSaveManager() = default;
   MockPasswordSaveManager(const MockPasswordSaveManager&) = delete;
   MockPasswordSaveManager& operator=(const MockPasswordSaveManager&) = delete;

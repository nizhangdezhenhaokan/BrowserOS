diff --git a/components/password_manager/core/browser/mock_password_form_manager_for_ui.h b/components/password_manager/core/browser/mock_password_form_manager_for_ui.h
index d2e88dbef0..de085f276e 100644
--- a/components/password_manager/core/browser/mock_password_form_manager_for_ui.h
+++ b/components/password_manager/core/browser/mock_password_form_manager_for_ui.h
@@ -13,6 +13,7 @@ namespace password_manager {
 
 class MockPasswordFormManagerForUI : public PasswordFormManagerForUI {
  public:
+  MOCK_METHOD(void, SaveWithNote, (const std::u16string&), (override));
   MockPasswordFormManagerForUI();
 
   MockPasswordFormManagerForUI(const MockPasswordFormManagerForUI&) = delete;

diff --git a/components/password_manager/core/browser/password_form_manager_for_ui.h b/components/password_manager/core/browser/password_form_manager_for_ui.h
index dd7257d80b..4f114cda62 100644
--- a/components/password_manager/core/browser/password_form_manager_for_ui.h
+++ b/components/password_manager/core/browser/password_form_manager_for_ui.h
@@ -69,6 +69,7 @@ class PasswordFormManagerForUI {
 
   // Handles save-as-new or update of the form managed by this manager.
   virtual void Save() = 0;
+  virtual void SaveWithNote(const std::u16string& note) = 0;
 
   // This method returns true if the current "update" is to a password that is
   // saved in Google Account.

diff --git a/chrome/browser/ui/toolbar/app_menu_model_unittest.cc b/chrome/browser/ui/toolbar/app_menu_model_unittest.cc
index 9a31c63604..36eb511e55 100644
--- a/chrome/browser/ui/toolbar/app_menu_model_unittest.cc
+++ b/chrome/browser/ui/toolbar/app_menu_model_unittest.cc
@@ -451,11 +451,9 @@ TEST_P(ExtensionsMenuModelTest, ExtensionsMenu) {
     ui::MenuModel* extensions_submenu = model.GetSubmenuModelAt(
         model.GetIndexOfCommandId(IDC_EXTENSIONS_SUBMENU).value());
     ASSERT_NE(extensions_submenu, nullptr);
-    ASSERT_EQ(2ul, extensions_submenu->GetItemCount());
+    ASSERT_EQ(1ul, extensions_submenu->GetItemCount());
     EXPECT_EQ(IDC_EXTENSIONS_SUBMENU_MANAGE_EXTENSIONS,
               extensions_submenu->GetCommandIdAt(0));
-    EXPECT_EQ(IDC_EXTENSIONS_SUBMENU_VISIT_CHROME_WEB_STORE,
-              extensions_submenu->GetCommandIdAt(1));
   }
 }
 
@@ -498,7 +496,7 @@ INSTANTIATE_TEST_SUITE_P(
                     IDC_SHOW_TRAVEL,
                     AppMenuModel::kMinOtherProfileCommandId));
 
-TEST_F(AppMenuModelTest, YourSavedInfoSubmenusShown) {
+TEST_F(AppMenuModelTest, PasswordsOnlyWithYourSavedInfoEnabled) {
   feature_list_.InitAndEnableFeature(
       autofill::features::kYourSavedInfoSettingsPage);
   AppMenuModel model(this, browser());
@@ -509,15 +507,21 @@ TEST_F(AppMenuModelTest, YourSavedInfoSubmenusShown) {
   ui::SimpleMenuModel* your_saved_info_menu = static_cast<ui::SimpleMenuModel*>(
       model.GetSubmenuModelAt(your_saved_info_menu_index));
 
-  EXPECT_TRUE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_CONTACT_INFO)
-                  .has_value());
-  EXPECT_TRUE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_IDENTITY_DOCS)
-                  .has_value());
-  EXPECT_TRUE(
+  ASSERT_EQ(1u, your_saved_info_menu->GetItemCount());
+  EXPECT_EQ(IDC_SHOW_PASSWORD_MANAGER, your_saved_info_menu->GetCommandIdAt(0));
+  EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_PAYMENT_METHODS)
+                   .has_value());
+  EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_ADDRESSES)
+                   .has_value());
+  EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_CONTACT_INFO)
+                   .has_value());
+  EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_IDENTITY_DOCS)
+                   .has_value());
+  EXPECT_FALSE(
       your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_TRAVEL).has_value());
 }
 
-TEST_F(AppMenuModelTest, YourSavedInfoSubmenusDisabled) {
+TEST_F(AppMenuModelTest, PasswordsOnlyWithYourSavedInfoDisabled) {
   feature_list_.InitAndDisableFeature(
       autofill::features::kYourSavedInfoSettingsPage);
   AppMenuModel model(this, browser());
@@ -528,6 +532,12 @@ TEST_F(AppMenuModelTest, YourSavedInfoSubmenusDisabled) {
   ui::SimpleMenuModel* your_saved_info_menu = static_cast<ui::SimpleMenuModel*>(
       model.GetSubmenuModelAt(your_saved_info_menu_index));
 
+  ASSERT_EQ(1u, your_saved_info_menu->GetItemCount());
+  EXPECT_EQ(IDC_SHOW_PASSWORD_MANAGER, your_saved_info_menu->GetCommandIdAt(0));
+  EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_PAYMENT_METHODS)
+                   .has_value());
+  EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_ADDRESSES)
+                   .has_value());
   EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_CONTACT_INFO)
                    .has_value());
   EXPECT_FALSE(your_saved_info_menu->GetIndexOfCommandId(IDC_SHOW_IDENTITY_DOCS)

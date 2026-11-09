diff --git a/chrome/browser/ui/toolbar/app_menu_model_unittest.cc b/chrome/browser/ui/toolbar/app_menu_model_unittest.cc
index 9a31c636049bebac9cfda2d732b5cfb770ee9958..c3eedf752c3f3f87cd8392d42e2b133029853b01 100644
--- a/chrome/browser/ui/toolbar/app_menu_model_unittest.cc
+++ b/chrome/browser/ui/toolbar/app_menu_model_unittest.cc
@@ -498,7 +498,7 @@ INSTANTIATE_TEST_SUITE_P(
                     IDC_SHOW_TRAVEL,
                     AppMenuModel::kMinOtherProfileCommandId));
 
-TEST_F(AppMenuModelTest, YourSavedInfoSubmenusShown) {
+TEST_F(AppMenuModelTest, PasswordsOnlyWithYourSavedInfoEnabled) {
   feature_list_.InitAndEnableFeature(
       autofill::features::kYourSavedInfoSettingsPage);
   AppMenuModel model(this, browser());
@@ -509,15 +509,21 @@ TEST_F(AppMenuModelTest, YourSavedInfoSubmenusShown) {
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
@@ -528,6 +534,12 @@ TEST_F(AppMenuModelTest, YourSavedInfoSubmenusDisabled) {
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

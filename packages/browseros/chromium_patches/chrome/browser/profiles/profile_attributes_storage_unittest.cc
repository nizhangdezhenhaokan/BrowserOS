diff --git a/chrome/browser/profiles/profile_attributes_storage_unittest.cc b/chrome/browser/profiles/profile_attributes_storage_unittest.cc
index 29ccfde5d70c15a0364787dc93c4185958505ba6..70774cd6a3c04a5335c8125c88e4dce0ba125a28 100644
--- a/chrome/browser/profiles/profile_attributes_storage_unittest.cc
+++ b/chrome/browser/profiles/profile_attributes_storage_unittest.cc
@@ -13,6 +13,7 @@
 #include "base/files/file_util.h"
 #include "base/format_macros.h"
 #include "base/functional/bind.h"
+#include "base/functional/callback_helpers.h"
 #include "base/scoped_observation.h"
 #include "base/strings/strcat.h"
 #include "base/strings/stringprintf.h"
@@ -753,6 +754,43 @@ TEST_F(ProfileAttributesStorageTest, ProfileNamesOnInit) {
   EXPECT_EQ(entry_2->GetName(), kCommonName);
 }
 
+TEST_F(ProfileAttributesStorageTest, LocalizeLegacyGensideAIDefaultName) {
+  DisableObserver();
+  const base::FilePath path = AddTestingProfile();
+  ProfileAttributesEntry* entry = storage()->GetProfileAttributesWithPath(path);
+  ASSERT_NE(entry, nullptr);
+
+  const std::u16string original_name =
+      l10n_util::GetStringUTF16(IDS_PROFILE_MENU_PLACEHOLDER_PROFILE_NAME);
+  base::ScopedClosureRunner restore_name(base::BindOnce(
+      [](std::u16string name) {
+        ui::ResourceBundle::GetSharedInstance().OverrideLocaleStringResource(
+            IDS_PROFILE_MENU_PLACEHOLDER_PROFILE_NAME, name);
+      },
+      original_name));
+  const std::u16string localized_name = u"\u60a8\u7684 GensideAI";
+  ui::ResourceBundle::GetSharedInstance().OverrideLocaleStringResource(
+      IDS_PROFILE_MENU_PLACEHOLDER_PROFILE_NAME, localized_name);
+
+  entry->SetLocalProfileName(u"Your GensideAI", /*is_default_name=*/true);
+  EXPECT_EQ(localized_name, entry->GetLocalProfileName());
+  EXPECT_EQ(localized_name, entry->GetName());
+  EXPECT_TRUE(entry->IsUsingDefaultName());
+
+  entry->SetEnterpriseProfileLabel(u"Company");
+  EXPECT_EQ(u"Company", entry->GetLocalProfileName());
+  entry->SetEnterpriseProfileLabel(u"");
+
+  entry->SetLocalProfileName(u"Your GensideAI", /*is_default_name=*/false);
+  EXPECT_EQ(u"Your GensideAI", entry->GetLocalProfileName());
+  EXPECT_EQ(u"Your GensideAI", entry->GetName());
+
+  entry->SetLocalProfileName(u"Work", /*is_default_name=*/false);
+  EXPECT_EQ(u"Work", entry->GetName());
+  entry->SetLocalProfileName(u"Person 2", /*is_default_name=*/true);
+  EXPECT_EQ(u"Person 2", entry->GetName());
+}
+
 TEST_F(ProfileAttributesStorageTest, EntryAccessors) {
   base::FilePath path = AddTestingProfile();
 

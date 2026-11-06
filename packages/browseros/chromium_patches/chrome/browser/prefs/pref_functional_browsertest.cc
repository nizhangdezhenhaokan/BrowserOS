diff --git a/chrome/browser/prefs/pref_functional_browsertest.cc b/chrome/browser/prefs/pref_functional_browsertest.cc
index c09ecb158d2764de6bc358fe6519a9854490f3dc..8b6abdedf11be3df8bc4a77d3afefed2afb3748c 100644
--- a/chrome/browser/prefs/pref_functional_browsertest.cc
+++ b/chrome/browser/prefs/pref_functional_browsertest.cc
@@ -232,8 +232,8 @@ IN_PROC_BROWSER_TEST_F(PrefsFunctionalTest, PRE_TestPrivacySecurityPrefs) {
   EXPECT_TRUE(prefs->GetBoolean(embedder_support::kAlternateErrorPagesEnabled));
   prefs->SetBoolean(embedder_support::kAlternateErrorPagesEnabled, false);
 
-  EXPECT_TRUE(prefs->GetBoolean(prefs::kSearchSuggestEnabled));
-  prefs->SetBoolean(prefs::kSearchSuggestEnabled, false);
+  EXPECT_FALSE(prefs->GetBoolean(prefs::kSearchSuggestEnabled));
+  prefs->SetBoolean(prefs::kSearchSuggestEnabled, true);
 }
 
 // Verify the security preference under privacy across restarts. Part2
@@ -245,7 +245,7 @@ IN_PROC_BROWSER_TEST_F(PrefsFunctionalTest, TestPrivacySecurityPrefs) {
   EXPECT_FALSE(prefs->GetBoolean(prefs::kSafeBrowsingEnabled));
   EXPECT_FALSE(
       prefs->GetBoolean(embedder_support::kAlternateErrorPagesEnabled));
-  EXPECT_FALSE(prefs->GetBoolean(prefs::kSearchSuggestEnabled));
+  EXPECT_TRUE(prefs->GetBoolean(prefs::kSearchSuggestEnabled));
 }
 
 // Verify that we have some Local State prefs.

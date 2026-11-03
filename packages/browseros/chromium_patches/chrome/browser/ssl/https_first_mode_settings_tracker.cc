diff --git a/chrome/browser/ssl/https_first_mode_settings_tracker.cc b/chrome/browser/ssl/https_first_mode_settings_tracker.cc
index 83e90858d1..81dbb3b6f5 100644
--- a/chrome/browser/ssl/https_first_mode_settings_tracker.cc
+++ b/chrome/browser/ssl/https_first_mode_settings_tracker.cc
@@ -252,6 +252,17 @@ HttpsFirstModeStartupState GetStartupDetailedState(Profile* profile) {
 HttpsFirstModeService::HttpsFirstModeService(Profile* profile,
                                              base::Clock* clock)
     : profile_(profile), clock_(clock) {
+  // BrowserOS defaults Secure connections to off. Persist both underlying
+  // prefs before registering observers so automatic enablement and security
+  // bundle migration cannot replace this default. Keep existing user or
+  // policy settings, and allow users to opt in through the settings page.
+  PrefService* prefs = profile_->GetPrefs();
+  if (!prefs->HasPrefPath(prefs::kHttpsOnlyModeEnabled) &&
+      !prefs->HasPrefPath(prefs::kHttpsFirstBalancedMode)) {
+    prefs->SetBoolean(prefs::kHttpsOnlyModeEnabled, false);
+    prefs->SetBoolean(prefs::kHttpsFirstBalancedMode, false);
+  }
+
   pref_change_registrar_.Init(profile_->GetPrefs());
   // Using base::Unretained() here is safe as the PrefChangeRegistrar is owned
   // by `this`.

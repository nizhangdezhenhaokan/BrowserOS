diff --git a/chrome/browser/profiles/profile.cc b/chrome/browser/profiles/profile.cc
index 3704d410b78db1eaa8e5aea339960f2fa1f24270..6eac2a2765421b279ab6ee7249d4db6a6ba8a864 100644
--- a/chrome/browser/profiles/profile.cc
+++ b/chrome/browser/profiles/profile.cc
@@ -337,7 +337,7 @@ const char Profile::kProfileKey[] = "__PROFILE__";
 void Profile::RegisterProfilePrefs(user_prefs::PrefRegistrySyncable* registry) {
   registry->RegisterBooleanPref(
       prefs::kSearchSuggestEnabled,
-      true,
+      false,
       user_prefs::PrefRegistrySyncable::SYNCABLE_PREF);
 #if BUILDFLAG(IS_ANDROID)
   registry->RegisterStringPref(

diff --git a/chrome/browser/ui/startup/infobar_utils.cc b/chrome/browser/ui/startup/infobar_utils.cc
index 4907b9a951040624eab323061636a222315194e5..c9d2f7329fa371c6eca0614c9bbbf15c2624cdfd 100644
--- a/chrome/browser/ui/startup/infobar_utils.cc
+++ b/chrome/browser/ui/startup/infobar_utils.cc
@@ -10,6 +10,7 @@
 #include "build/branding_buildflags.h"
 #include "build/buildflag.h"
 #include "chrome/browser/browser_process.h"
+#include "chrome/browser/browseros/core/browseros_product.h"
 #include "chrome/browser/obsolete_system/obsolete_system.h"
 #include "chrome/browser/profiles/profile.h"
 #include "chrome/browser/ui/browser.h"
@@ -185,10 +186,6 @@ void AddInfoBarsIfNecessary(BrowserWindowInterface* browser,
   infobars::ContentInfoBarManager* infobar_manager =
       infobars::ContentInfoBarManager::FromWebContents(web_contents);

-  if (!google_apis::HasAPIKeyConfigured()) {
-    GoogleApiKeysInfoBarDelegate::Create(infobar_manager);
-  }
-
   if (ObsoleteSystem::IsObsoleteNowOrSoon()) {
     PrefService* local_state = g_browser_process->local_state();
     if (!local_state ||
@@ -199,9 +196,14 @@ void AddInfoBarsIfNecessary(BrowserWindowInterface* browser,

   OSCryptAsyncAvailabilityInfoBarDelegate::MaybeCreate(browser);

+#if BUILDFLAG(IS_WIN) || BUILDFLAG(IS_MAC) || BUILDFLAG(IS_LINUX)
+  const bool show_optional_startup_infobars = !browseros::IsBrowserOSProduct();
+#endif
+
 #if BUILDFLAG(IS_WIN)
   if (auto* startup_launch_manager =
-          StartupLaunchManager::From(g_browser_process)) {
+          StartupLaunchManager::From(g_browser_process);
+      startup_launch_manager && show_optional_startup_infobars) {
     startup_launch_manager->SetInfoBarManager(
         std::make_unique<StartupLaunchInfoBarManagerImpl>());
     startup_launch_manager->MaybeShowInfoBars();
@@ -223,7 +225,8 @@ void AddInfoBarsIfNecessary(BrowserWindowInterface* browser,
   }

 #if BUILDFLAG(IS_MAC) || BUILDFLAG(IS_WIN) || BUILDFLAG(IS_LINUX)
-  if (base::FeatureList::IsEnabled(features::kSessionRestoreInfobar)) {
+  if (show_optional_startup_infobars &&
+      base::FeatureList::IsEnabled(features::kSessionRestoreInfobar)) {
     auto* session_restore_infobar_controller =
         session_restore_infobar::SessionRestoreInfobarController::From(browser);
     session_restore_infobar_controller->MaybeShowInfoBar(*profile,
@@ -239,7 +242,8 @@ void AddInfoBarsIfNecessary(BrowserWindowInterface* browser,
       const int choice = (seed > 0) ? (seed % 2) : base::RandIntInclusive(0, 1);

       base::OnceCallback<void(bool)> pdf_callback = base::DoNothing();
-      if (base::FeatureList::IsEnabled(features::kPdfInfoBar)) {
+      if (show_optional_startup_infobars &&
+          base::FeatureList::IsEnabled(features::kPdfInfoBar)) {
         pdf_callback = base::BindOnce(
             &pdf::infobar::PdfInfoBarController::MaybeShowInfoBarAtStartup,
             browser->GetWeakPtr());
@@ -258,7 +262,8 @@ void AddInfoBarsIfNecessary(BrowserWindowInterface* browser,
       // Default browser prompt with either pinning if enabled or fallback to
       // pdf if enabled.
       base::OnceCallback<void(bool)> callback = base::DoNothing();
-      if (base::FeatureList::IsEnabled(features::kPdfInfoBar)) {
+      if (show_optional_startup_infobars &&
+          base::FeatureList::IsEnabled(features::kPdfInfoBar)) {
         callback = base::BindOnce(
             &pdf::infobar::PdfInfoBarController::MaybeShowInfoBarAtStartup,
             browser->GetWeakPtr());

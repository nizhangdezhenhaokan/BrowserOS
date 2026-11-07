diff --git a/chrome/browser/resources/settings/about_page/about_page.ts b/chrome/browser/resources/settings/about_page/about_page.ts
index dd9d93e518b3665fa3745bf03cbc126804f55e65..ab526b1ea5d884a83c643ffcbe3ee5703d4d7c66 100644
--- a/chrome/browser/resources/settings/about_page/about_page.ts
+++ b/chrome/browser/resources/settings/about_page/about_page.ts
@@ -221,10 +221,6 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
     event.stopPropagation();
   }
 
-  protected onHelpClick_() {
-    this.aboutBrowserProxy_.openHelpPage();
-  }
-
   protected onRelaunchClick_() {
     this.performRestart(RestartType.RELAUNCH);
   }

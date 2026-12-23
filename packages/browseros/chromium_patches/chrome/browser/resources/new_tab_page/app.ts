diff --git a/chrome/browser/resources/new_tab_page/app.ts b/chrome/browser/resources/new_tab_page/app.ts
index c28f37eaed..dd9ed7e7a0 100644
--- a/chrome/browser/resources/new_tab_page/app.ts
+++ b/chrome/browser/resources/new_tab_page/app.ts
@@ -239,6 +239,13 @@ export class AppElement extends AppElementBase {
       oneGoogleBarIframePath_: {type: String},
       oneGoogleBarLoaded_: {type: Boolean},
       theme_: {type: Object},
+
+      gensideaiBranding_: {
+        type: Boolean,
+        reflect: true,
+        attribute: 'gensideai-branding',
+      },
+      gensideaiProductName_: {type: String},
       showCustomize_: {type: Boolean},
       showCustomizeChromeText_: {type: Boolean},
       showWallpaperSearch_: {type: Boolean},
@@ -400,6 +407,11 @@ export class AppElement extends AppElementBase {
   protected accessor oneGoogleBarIframePath_: string|undefined;
   protected accessor oneGoogleBarLoaded_: boolean = false;
   protected accessor theme_: Theme|null = null;
+  protected accessor gensideaiBranding_: boolean =
+      loadTimeData.valueExists('gensideaiBranding') &&
+      loadTimeData.getBoolean('gensideaiBranding');
+  protected accessor gensideaiProductName_: string = this.gensideaiBranding_ ?
+      loadTimeData.getString('gensideaiProductName') : '';
   protected accessor showCustomize_: boolean = false;
   protected accessor showCustomizeChromeText_: boolean = false;
   protected accessor showWallpaperSearch_: boolean = false;
@@ -440,8 +452,9 @@ export class AppElement extends AppElementBase {
       loadTimeData.getBoolean('contextManagementInComposeboxEnabled');
   protected accessor logoEnabled_: boolean =
       loadTimeData.getBoolean('logoEnabled');
+  // The branded page omits the Google bar iframe (Images and Google apps).
   protected accessor oneGoogleBarEnabled_: boolean =
-      loadTimeData.getBoolean('oneGoogleBarEnabled');
+      !this.gensideaiBranding_ && loadTimeData.getBoolean('oneGoogleBarEnabled');
   protected accessor shortcutsEnabled_: boolean =
       loadTimeData.getBoolean('shortcutsEnabled');
   protected accessor middleSlotPromoEnabled_: boolean =
@@ -1591,7 +1604,7 @@ export class AppElement extends AppElementBase {
     }
     for (const target of e.composedPath()) {
       switch (target) {
-        case $$(this, 'ntp-logo'):
+        case $$(this, '#logo'):
           recordClick(NtpElement.LOGO);
           return;
         case $$(this, 'ntp-searchbox'):

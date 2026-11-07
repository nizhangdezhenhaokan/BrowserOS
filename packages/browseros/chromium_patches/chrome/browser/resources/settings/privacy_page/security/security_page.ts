diff --git a/chrome/browser/resources/settings/privacy_page/security/security_page.ts b/chrome/browser/resources/settings/privacy_page/security/security_page.ts
index f0ca661a0511ffc67b56782036f4523359a62618..3de3d3bf73a3a8ca5c7fd8faac3cef2acf4a0307 100644
--- a/chrome/browser/resources/settings/privacy_page/security/security_page.ts
+++ b/chrome/browser/resources/settings/privacy_page/security/security_page.ts
@@ -484,10 +484,6 @@ export class SettingsSecurityPageElement extends
         loadTimeData.getString('certManagementV2URL'));
   }
 
-  private onAdvancedProtectionProgramLinkClick_() {
-    window.open(loadTimeData.getString('advancedProtectionURL'));
-  }
-
   private onJavascriptOptimizerSettingsClick_() {
     Router.getInstance().navigateTo(routes.SITE_SETTINGS_JAVASCRIPT_OPTIMIZER);
   }
@@ -496,12 +492,6 @@ export class SettingsSecurityPageElement extends
     Router.getInstance().navigateTo(routes.SECURITY_KEYS);
   }
 
-  private onEnhancedProtectionLearnMoreClick_(e: Event) {
-    OpenWindowProxyImpl.getInstance().openUrl(
-        loadTimeData.getString('enhancedProtectionHelpCenterURL'));
-    e.preventDefault();
-  }
-
   private onSafeBrowsingExtendedReportingChange_() {
     this.metricsBrowserProxy_.recordSettingsPageHistogram(
         PrivacyElementInteractions.IMPROVE_SECURITY);

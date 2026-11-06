diff --git a/chrome/browser/resources/settings/privacy_page/security/security_page.ts b/chrome/browser/resources/settings/privacy_page/security/security_page.ts
index f0ca661a0511ffc67b56782036f4523359a62618..920a42915df6bef3166fe468cc75256896469717 100644
--- a/chrome/browser/resources/settings/privacy_page/security/security_page.ts
+++ b/chrome/browser/resources/settings/privacy_page/security/security_page.ts
@@ -496,12 +496,6 @@ export class SettingsSecurityPageElement extends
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

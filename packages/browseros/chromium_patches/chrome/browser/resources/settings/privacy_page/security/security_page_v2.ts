diff --git a/chrome/browser/resources/settings/privacy_page/security/security_page_v2.ts b/chrome/browser/resources/settings/privacy_page/security/security_page_v2.ts
index 77f81ea0615ddd6e566414dca631ef3d508d88a3..9668fe07bdb457af08f1cc6439da8d2686c5fa28 100644
--- a/chrome/browser/resources/settings/privacy_page/security/security_page_v2.ts
+++ b/chrome/browser/resources/settings/privacy_page/security/security_page_v2.ts
@@ -24,6 +24,7 @@ import {CrSettingsPrefs} from '/shared/settings/prefs/prefs_types.js';
 import type {SecureDnsSetting, SecurityPageBrowserProxy} from '/shared/settings/security_page/security_page_browser_proxy.js';
 import {SecureDnsMode, SecureDnsUiManagementMode, SecurityPageBrowserProxyImpl} from '/shared/settings/security_page/security_page_browser_proxy.js';
 import type {CrButtonElement} from 'chrome://resources/cr_elements/cr_button/cr_button.js';
+import {I18nMixin} from 'chrome://resources/cr_elements/i18n_mixin.js';
 import {WebUiListenerMixin} from 'chrome://resources/cr_elements/web_ui_listener_mixin.js';
 import {assert, assertNotReachedCase} from 'chrome://resources/js/assert.js';
 import {EventTracker} from 'chrome://resources/js/event_tracker.js';
@@ -96,7 +97,7 @@ export interface SettingsSecurityPageV2Element {
 }
 
 const SettingsSecurityPageV2ElementBase = RouteObserverMixin(
-    SettingsViewMixin(WebUiListenerMixin(PrefsMixin(PolymerElement))));
+    SettingsViewMixin(WebUiListenerMixin(PrefsMixin(I18nMixin(PolymerElement)))));
 
 export class SettingsSecurityPageV2Element extends
     SettingsSecurityPageV2ElementBase {
@@ -610,19 +611,6 @@ export class SettingsSecurityPageV2Element extends
     Router.getInstance().navigateTo(routes.SECURITY_KEYS);
   }
 
-  private onAdvancedProtectionProgramClick_(e: Event) {
-    OpenWindowProxyImpl.getInstance().openUrl(
-        loadTimeData.getString('advancedProtectionURL'));
-    // The Advanced Protection Program link is part of a string that is
-    // contained in a link-row. The default link navigation action will
-    // be ignored to ensure that the click will only be registered for
-    // the link inside the string and not also for the link-row.
-    if ((e.target as HTMLElement).tagName === 'A') {
-      e.preventDefault();
-      return;
-    }
-  }
-
   private onManageSiteExceptionsClick_() {
     Router.getInstance().navigateTo(routes.SITE_SETTINGS_JAVASCRIPT_OPTIMIZER);
   }

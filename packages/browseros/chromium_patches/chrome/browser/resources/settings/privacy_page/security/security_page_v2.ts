diff --git a/chrome/browser/resources/settings/privacy_page/security/security_page_v2.ts b/chrome/browser/resources/settings/privacy_page/security/security_page_v2.ts
index 77f81ea0615ddd6e566414dca631ef3d508d88a3..6b6a61e304a168506e1f6249f720c03f30bcf8dc 100644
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

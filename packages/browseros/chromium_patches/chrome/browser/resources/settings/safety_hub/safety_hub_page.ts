diff --git a/chrome/browser/resources/settings/safety_hub/safety_hub_page.ts b/chrome/browser/resources/settings/safety_hub/safety_hub_page.ts
index 52f6a991295cb0e401b7eea72556eb417c83f47a..c3fa7656c2b5fec8e738d6eb9c0e41e276bf6d72 100644
--- a/chrome/browser/resources/settings/safety_hub/safety_hub_page.ts
+++ b/chrome/browser/resources/settings/safety_hub/safety_hub_page.ts
@@ -22,7 +22,6 @@ import './unused_site_permissions_module.js';
 import {PrefsMixin} from '/shared/settings/prefs/prefs_mixin.js';
 import {I18nMixin} from 'chrome://resources/cr_elements/i18n_mixin.js';
 import {WebUiListenerMixin} from 'chrome://resources/cr_elements/web_ui_listener_mixin.js';
-import {assertNotReached} from 'chrome://resources/js/assert.js';
 import {PolymerElement} from 'chrome://resources/polymer/v3_0/polymer/polymer_bundled.min.js';
 
 import {PasswordManagerImpl, PasswordManagerPage} from '../autofill_page/password_manager_proxy.js';
@@ -36,7 +35,6 @@ import {SettingsViewMixin} from '../settings_page/settings_view_mixin.js';
 
 import type {CardInfo, NotificationPermission, SafetyHubBrowserProxy, UnusedSitePermissions} from './safety_hub_browser_proxy.js';
 import {CardState, SafetyHubBrowserProxyImpl, SafetyHubEvent} from './safety_hub_browser_proxy.js';
-import type {SiteInfo} from './safety_hub_module.js';
 import {getTemplate} from './safety_hub_page.html.js';
 
 export interface SettingsSafetyHubPageElement {
@@ -95,8 +93,6 @@ export class SettingsSafetyHubPageElement extends
             'computeShowNoRecommendationsState_(showUnusedSitePermissions_.*, showExtensions_.*, showNotificationPermissions_.*)',
       },
 
-      userEducationItemList_: Array,
-
       // Whether the data for notification permissions is ready.
       hasDataForNotificationPermissions_: Boolean,
 
@@ -141,7 +137,6 @@ export class SettingsSafetyHubPageElement extends
   declare private showExtensions_: boolean;
   declare private hasDataForExtensions_: boolean;
   private shouldRecordMetric_: boolean = false;
-  declare private userEducationItemList_: SiteInfo[];
   declare private versionCardRole_: string;
   declare private versionCardAriaDescription_: string;
   private browserProxy_: SafetyHubBrowserProxy =
@@ -152,7 +147,6 @@ export class SettingsSafetyHubPageElement extends
   override connectedCallback() {
     this.initializeCards_();
     this.initializeModules_();
-    this.initializeUserEducation_();
 
     super.connectedCallback();
   }
@@ -227,26 +221,6 @@ export class SettingsSafetyHubPageElement extends
         (num: number) => this.onExtensionsChanged_(num));
   }
 
-  private initializeUserEducation_() {
-    this.userEducationItemList_ = [
-      {
-        origin: this.i18n('safetyHubUserEduDataHeader'),
-        detail: this.i18nAdvanced('safetyHubUserEduDataSubheader'),
-        icon: 'settings20:chrome-filled',
-      },
-      {
-        origin: this.i18n('safetyHubUserEduIncognitoHeader'),
-        detail: this.i18nAdvanced('safetyHubUserEduIncognitoSubheader'),
-        icon: 'settings20:incognito-unfilled',
-      },
-      {
-        origin: this.i18n('safetyHubUserEduSafeBrowsingHeader'),
-        detail: this.i18nAdvanced('safetyHubUserEduSafeBrowsingSubheader'),
-        icon: 'cr:security',
-      },
-    ];
-  }
-
   private onPasswordsClick_() {
     this.metricsBrowserProxy_.recordSafetyHubCardStateClicked(
         'Settings.SafetyHub.PasswordsCard.StatusOnClick',
@@ -281,29 +255,6 @@ export class SettingsSafetyHubPageElement extends
     }
   }
 
-  private onEducationLinkClick_(event: CustomEvent<HTMLAnchorElement>) {
-    this.browserProxy_.recordSafetyHubInteraction();
-    const headerString =
-        event.detail.querySelector('.site-representation')!.textContent;
-
-    switch (headerString) {
-      case this.i18n('safetyHubUserEduDataHeader'):
-        this.metricsBrowserProxy_.recordAction(
-            'Settings.SafetyHub.SafetyToolsLinkClicked');
-        break;
-      case this.i18n('safetyHubUserEduIncognitoHeader'):
-        this.metricsBrowserProxy_.recordAction(
-            'Settings.SafetyHub.IncognitoLinkClicked');
-        break;
-      case this.i18n('safetyHubUserEduSafeBrowsingHeader'):
-        this.metricsBrowserProxy_.recordAction(
-            'Settings.SafetyHub.SafeBrowsingLinkClicked');
-        break;
-      default:
-        assertNotReached();
-    }
-  }
-
   private onVersionKeyPress_(e: KeyboardEvent) {
     e.stopPropagation();
     if (this.isEnterOrSpaceClicked_(e)) {

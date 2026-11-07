diff --git a/chrome/browser/resources/settings/performance_page/speed_page.ts b/chrome/browser/resources/settings/performance_page/speed_page.ts
index bcdb85ba323813aa26152c50ccc4137e4a0e5e05..1aa7c071e13e11a2aa866b019f51177993b788cc 100644
--- a/chrome/browser/resources/settings/performance_page/speed_page.ts
+++ b/chrome/browser/resources/settings/performance_page/speed_page.ts
@@ -16,7 +16,6 @@ import '../settings_shared.css.js';
 import {PrefsMixin} from '/shared/settings/prefs/prefs_mixin.js';
 import {CrSettingsPrefs} from '/shared/settings/prefs/prefs_types.js';
 import {assert} from 'chrome://resources/js/assert.js';
-import {OpenWindowProxyImpl} from 'chrome://resources/js/open_window_proxy.js';
 import {PluralStringProxyImpl} from 'chrome://resources/js/plural_string_proxy.js';
 import {PolymerElement} from 'chrome://resources/polymer/v3_0/polymer/polymer_bundled.min.js';
 
@@ -26,7 +25,7 @@ import type {SettingsRadioGroupElement} from '../controls/settings_radio_group.j
 import type {SettingsToggleButtonElement} from '../controls/settings_toggle_button.js';
 import {loadTimeData} from '../i18n_setup.js';
 
-import {NetworkPredictionOptions} from './constants.js';
+import {getPerformanceDescriptionWithoutLinks, NetworkPredictionOptions} from './constants.js';
 import type {CpuPerformanceInfo} from './performance_browser_proxy.js';
 import {PerformanceBrowserProxyImpl, PerformanceFeedbackCategory} from './performance_browser_proxy.js';
 import {getTemplate} from './speed_page.html.js';
@@ -150,6 +149,10 @@ export class SpeedPageElement extends SpeedPageElementBase {
     return value !== NetworkPredictionOptions.DISABLED;
   }
 
+  private getDescriptionWithoutLinks_(key: string): string {
+    return getPerformanceDescriptionWithoutLinks(key);
+  }
+
   private onPreloadingStateChange_() {
     // Automatic expanding is disabled so that the radio buttons are collapsed
     // initially. Because of this, radio buttons' expanded states need to be
@@ -158,11 +161,6 @@ export class SpeedPageElement extends SpeedPageElementBase {
     this.$.preloadingStandard.updateCollapsed();
   }
 
-  private onPreloadingLearnMoreLinkClick_() {
-    OpenWindowProxyImpl.getInstance().openUrl(
-        loadTimeData.getString('preloadingLearnMoreUrl'));
-  }
-
   // <if expr="_google_chrome">
   private onSendFeedbackClick_(e: Event) {
     e.stopPropagation();

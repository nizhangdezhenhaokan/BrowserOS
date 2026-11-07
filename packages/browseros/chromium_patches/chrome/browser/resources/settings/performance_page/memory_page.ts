diff --git a/chrome/browser/resources/settings/performance_page/memory_page.ts b/chrome/browser/resources/settings/performance_page/memory_page.ts
index 1913238838fb1a237ef9fee1ab4bd798a23a8827..cbdb7d2c6bca9af6cf3709676ff5bc29da15c509 100644
--- a/chrome/browser/resources/settings/performance_page/memory_page.ts
+++ b/chrome/browser/resources/settings/performance_page/memory_page.ts
@@ -11,12 +11,11 @@ import '../settings_page/settings_section.js';
 import '../settings_shared.css.js';
 
 import {PrefsMixin} from '/shared/settings/prefs/prefs_mixin.js';
-import {OpenWindowProxyImpl} from 'chrome://resources/js/open_window_proxy.js';
 import {PolymerElement} from 'chrome://resources/polymer/v3_0/polymer/polymer_bundled.min.js';
 
 import type {SettingsToggleButtonElement} from '../controls/settings_toggle_button.js';
-import {loadTimeData} from '../i18n_setup.js';
 
+import {getPerformanceDescriptionWithoutLinks} from './constants.js';
 import {getTemplate} from './memory_page.html.js';
 import {PerformanceBrowserProxyImpl, PerformanceFeedbackCategory} from './performance_browser_proxy.js';
 import type {PerformanceMetricsProxy} from './performance_metrics_proxy.js';
@@ -70,6 +69,10 @@ export class SettingsMemoryPageElement extends SettingsMemoryPageElementBase {
   private metricsProxy_: PerformanceMetricsProxy =
       PerformanceMetricsProxyImpl.getInstance();
 
+  private getDescriptionWithoutLinks_(key: string): string {
+    return getPerformanceDescriptionWithoutLinks(key);
+  }
+
   private onMemorySaverModeChange_() {
     this.metricsProxy_.recordMemorySaverModeChanged(
         this.getPref<number>(MEMORY_SAVER_MODE_PREF).value);
@@ -84,11 +87,6 @@ export class SettingsMemoryPageElement extends SettingsMemoryPageElementBase {
     return value !== MemorySaverModeState.DISABLED;
   }
 
-  private onMemorySaverLearnMoreLinkClick_() {
-    OpenWindowProxyImpl.getInstance().openUrl(
-        loadTimeData.getString('memorySaverLearnMoreUrl'));
-  }
-
   // <if expr="_google_chrome">
   private onSendFeedbackClick_(e: Event) {
     e.stopPropagation();

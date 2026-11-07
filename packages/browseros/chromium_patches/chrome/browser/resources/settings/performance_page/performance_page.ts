diff --git a/chrome/browser/resources/settings/performance_page/performance_page.ts b/chrome/browser/resources/settings/performance_page/performance_page.ts
index 8c7bbf4702d2ad60c581c48b058ac2e984aa4537..cc544ae8e530561433123e885d0e0640232b1c04 100644
--- a/chrome/browser/resources/settings/performance_page/performance_page.ts
+++ b/chrome/browser/resources/settings/performance_page/performance_page.ts
@@ -11,14 +11,13 @@ import './tab_discard/exception_list.js';
 
 import {PrefsMixin} from '/shared/settings/prefs/prefs_mixin.js';
 import {HelpBubbleMixin} from 'chrome://resources/cr_components/help_bubble/help_bubble_mixin.js';
-import {OpenWindowProxyImpl} from 'chrome://resources/js/open_window_proxy.js';
 import {afterNextRender, PolymerElement} from 'chrome://resources/polymer/v3_0/polymer/polymer_bundled.min.js';
 
 import type {SettingsToggleButtonElement} from '../controls/settings_toggle_button.js';
-import {loadTimeData} from '../i18n_setup.js';
 import {routes} from '../route.js';
 import {Router} from '../router.js';
 
+import {getPerformanceDescriptionWithoutLinks} from './constants.js';
 import {PerformanceBrowserProxyImpl, PerformanceFeedbackCategory} from './performance_browser_proxy.js';
 import type {PerformanceMetricsProxy} from './performance_metrics_proxy.js';
 import {PerformanceMetricsProxyImpl} from './performance_metrics_proxy.js';
@@ -56,6 +55,10 @@ export class SettingsPerformancePageElement extends
   private metricsProxy_: PerformanceMetricsProxy =
       PerformanceMetricsProxyImpl.getInstance();
 
+  private getDescriptionWithoutLinks_(key: string): string {
+    return getPerformanceDescriptionWithoutLinks(key);
+  }
+
   override ready() {
     super.ready();
     // Remove afterNextRender when feature is launched and dom-if is removed.
@@ -76,16 +79,6 @@ export class SettingsPerformancePageElement extends
         this.getPref<boolean>(DISCARD_RING_PREF).value);
   }
 
-  private onDiscardRingTreatmentLearnMoreLinkClick_() {
-    OpenWindowProxyImpl.getInstance().openUrl(
-        loadTimeData.getString('discardRingTreatmentLearnMoreUrl'));
-  }
-
-  private onPerformanceInterventionLearnMoreLinkClick_() {
-    OpenWindowProxyImpl.getInstance().openUrl(
-        loadTimeData.getString('performanceInterventionLearnMoreUrl'));
-  }
-
   private onTabHoverPreviewCardLinkClick_(): void {
     Router.getInstance().navigateTo(routes.APPEARANCE);
   }

diff --git a/chrome/browser/resources/settings/a11y_page/a11y_page.ts b/chrome/browser/resources/settings/a11y_page/a11y_page.ts
index bcfee1e27dd12b856982352afe240873ce7c487e..6f5f3f125aac072773541b480fc5bb5dc164e46d 100644
--- a/chrome/browser/resources/settings/a11y_page/a11y_page.ts
+++ b/chrome/browser/resources/settings/a11y_page/a11y_page.ts
@@ -4,9 +4,7 @@
 
 /**
  * @fileoverview
- * 'settings-a11y-page' is the small section of advanced settings with
- * a link to the web store accessibility page on most platforms, and
- * a subpage with lots of other settings on Chrome OS.
+ * 'settings-a11y-page' contains the browser accessibility settings.
  */
 import 'chrome://resources/cr_elements/cr_link_row/cr_link_row.js';
 import '../controls/settings_toggle_button.js';
@@ -207,12 +205,6 @@ export class SettingsA11yPageElement extends SettingsA11yPageElementBase {
   }
   // </if>
 
-  /** private */
-  private onMoreFeaturesLinkClick_() {
-    window.open(
-        'https://chrome.google.com/webstore/category/collection/3p_accessibility_extensions');
-  }
-
   // <if expr="is_win or is_linux">
   private onOverscrollHistoryNavigationChange_(event: Event) {
     const enabled = (event.target as SettingsToggleButtonElement).checked;

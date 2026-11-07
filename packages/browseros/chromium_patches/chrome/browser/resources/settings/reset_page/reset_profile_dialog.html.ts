diff --git a/chrome/browser/resources/settings/reset_page/reset_profile_dialog.html.ts b/chrome/browser/resources/settings/reset_page/reset_profile_dialog.html.ts
index 158cc884540c578c522af185d5f12fab723984d5..6f13b8a1cd4740b3aa7f36252704b5fb944e059c 100644
--- a/chrome/browser/resources/settings/reset_page/reset_profile_dialog.html.ts
+++ b/chrome/browser/resources/settings/reset_page/reset_profile_dialog.html.ts
@@ -17,9 +17,6 @@ export function getHtml(this: SettingsResetProfileDialogElement) {
   <div id="dialog-body" slot="body">
     <span .innerHTML="${this.getExplanationText_()}">
     </span>
-    <a href="$i18nRaw{resetPageLearnMoreUrl}"
-        aria-label="$i18n{resetLearnMoreAccessibilityText}"
-        target="_blank">$i18n{learnMore}</a>
   </div>
   <div slot="button-container">
     <div class="spinner" ?hidden="${!this.clearingInProgress_}"></div>
@@ -33,7 +30,7 @@ export function getHtml(this: SettingsResetProfileDialogElement) {
     </cr-button>
   </div>
   <div slot="footer">
-    <cr-checkbox id="sendSettings" checked>
+    <cr-checkbox id="sendSettings">
       $i18nRaw{resetPageFeedback}
     </cr-checkbox>
   </div>

diff --git a/chrome/browser/resources/settings/about_page/about_page.html.ts b/chrome/browser/resources/settings/about_page/about_page.html.ts
index b9ac4e634feddf9e14a6da7c36fcb49fa143c032..1f3c28e96c4dcb26a0f4a9561619c14947c03956 100644
--- a/chrome/browser/resources/settings/about_page/about_page.html.ts
+++ b/chrome/browser/resources/settings/about_page/about_page.html.ts
@@ -13,7 +13,7 @@ export function getHtml(this: SettingsAboutPageElement) {
   return html`<!--_html_template_start_-->
-<settings-section page-title="$i18n{aboutPageTitle}">
+<settings-section page-title="关于GensideAI">
   <div class="cr-row two-line first">
-    <img id="productLogo" @click="${this.onProductLogoClick_}"
+    <img id="productLogo"
         srcset="chrome://theme/current-channel-logo@1x 1x,
                 chrome://theme/current-channel-logo@2x 2x"
         alt="$i18n{aboutProductLogoAlt}"
@@ -40,11 +40,6 @@ export function getHtml(this: SettingsAboutPageElement) {
         <div role="alert" aria-live="polite"
             .innerHTML="${this.getUpdateStatusMessage_()}">
         </div>
-        <a ?hidden="${!this.shouldShowLearnMoreLink_()}" target="_blank"
-            href="https://support.google.com/chrome?p=update_error"
-            aria-label="$i18nPolymer{aboutLearnMoreUpdatingErrors}">
-          $i18n{learnMore}
-        </a>
       </div>
       <span id="deprecationWarning"
           ?hidden="${!this.obsoleteSystemInfo_.obsolete}">
@@ -55,11 +50,19 @@ export function getHtml(this: SettingsAboutPageElement) {
         </a>
       </span>
 </if>
-      <div class="secondary">$i18n{aboutBrowserVersion}</div>
+      <div class="secondary">GensideAI - $i18n{aboutBrowserOSVersion}</div>
     </div>
 <if expr="not is_chromeos">
     <div class="separator" ?hidden="${!this.showButtonContainer_}"></div>
     <span id="buttonContainer" ?hidden="${!this.showButtonContainer_}">
+<if expr="is_win">
+      <cr-button id="checkForUpdates"
+          ?hidden="${!this.shouldShowCheckForUpdates_()}"
+          ?disabled="${this.isCheckForUpdatesDisabled_()}"
+          @click="${this.onCheckForUpdatesClick_}">
+        $i18n{aboutCheckForUpdates}
+      </cr-button>
+</if>
       <cr-button id="relaunch" ?hidden="${!this.showRelaunch_}"
           @click="${this.onRelaunchClick_}">
         $i18n{aboutRelaunch}
@@ -75,12 +78,6 @@ export function getHtml(this: SettingsAboutPageElement) {
         @click="${this.onPromoteUpdaterClick_}">
       <div class="flex">
         ${this.promoteUpdaterStatus_.text}
-        <a href="https://support.google.com/chrome/answer/95414"
-            target="_blank" id="updaterLearnMore"
-            @click="${this.onLearnMoreClick_}"
-            aria-label="$i18nPolymer{aboutLearnMoreUpdating}">
-          $i18n{learnMore}
-        </a>
       </div>
       <cr-icon-button class="subpage-arrow"
           ?hidden="${!this.promoteUpdaterStatus_.actionable}"
@@ -89,8 +86,6 @@ export function getHtml(this: SettingsAboutPageElement) {
     </div>
   ` : ''}
 </if>
-  <cr-link-row class="hr" id="help" @click="${this.onHelpClick_}"
-      label="$i18n{aboutGetHelpUsingChrome}" external></cr-link-row>
 <if expr="_google_chrome">
   <cr-link-row class="hr" id="reportIssue" @click="${this.onReportIssueClick_}"
       ?hidden="${!this.feedbackAllowedPref_?.value}"
@@ -105,29 +100,12 @@ export function getHtml(this: SettingsAboutPageElement) {
       ?hidden="${!this.isManaged_}"></cr-link-row>
 </settings-section>

-<settings-section>
-  <div class="info-sections">
-    <div class="info-section">
-      <div class="secondary">$i18n{aboutProductTitle}</div>
-      <div class="secondary">$i18n{aboutProductCopyright}</div>
-    </div>
-
-    <div class="info-section">
-      <div class="secondary">$i18nRaw{aboutProductLicense}</div>
-    </div>
-<if expr="_google_chrome or _is_chrome_for_testing_branded">
-    <div class="secondary">
-      <a id="tos" href="$i18n{aboutTermsURL}">$i18n{aboutProductTos}</a>
-    </div>
-</if>
 <if expr="not is_chromeos">
-    ${this.shouldShowRelaunchDialog ? html`
-      <relaunch-confirmation-dialog .restartType="${RestartType.RELAUNCH}"
-          @close="${this.onRelaunchDialogClose}"></relaunch-confirmation-dialog>
-    ` : ''}
+${this.shouldShowRelaunchDialog ? html`
+  <relaunch-confirmation-dialog .restartType="${RestartType.RELAUNCH}"
+      @close="${this.onRelaunchDialogClose}"></relaunch-confirmation-dialog>
+` : ''}
 </if>
-  </div>
-</settings-section>
 <!--_html_template_end_-->`;
   // clang-format on
 }

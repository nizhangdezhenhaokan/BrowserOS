diff --git a/ui/webui/resources/cr_components/most_visited/most_visited.html.ts b/ui/webui/resources/cr_components/most_visited/most_visited.html.ts
index 9eb4373cad..dd3a0d52b9 100644
--- a/ui/webui/resources/cr_components/most_visited/most_visited.html.ts
+++ b/ui/webui/resources/cr_components/most_visited/most_visited.html.ts
@@ -88,9 +88,27 @@ export function getHtml(this: MostVisitedElement) {
       </div>
     </cr-button>
   </div>
-  <cr-dialog id="dialog" @close="${this.onDialogClose_}">
+  <cr-dialog id="dialog" @close="${this.onDialogClose_}"
+      .ariaDescriptionText="${this.gensideaiBranding && !this.dialogIsReadonly_ ?
+        this.i18n('gensideaiShortcutDescription') : ''}">
     <div slot="title">${this.dialogTitle_}</div>
+    ${this.gensideaiBranding ? html`
+      <button id="gensideaiDialogClose" slot="header" type="button"
+          title="${this.i18n('close')}" aria-label="${this.i18n('close')}"
+          @click="${this.onDialogCancelClick_}">
+        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
+            stroke-width="1.5" stroke-linecap="round"
+            aria-hidden="true" focusable="false">
+          <path d="m6 6 12 12M18 6 6 18"></path>
+        </svg>
+      </button>
+    ` : ''}
     <div slot="body" id="dialogContent">
+      ${this.gensideaiBranding && !this.dialogIsReadonly_ ? html`
+        <p id="gensideaiShortcutDescription">
+          ${this.i18n('gensideaiShortcutDescription')}
+        </p>
+      ` : ''}
       ${this.isFromEnterpriseShortcut_(this.dialogSource_) ? html`
         <div id="policySubtitleContainer">
           <cr-icon icon="cr:domain"></cr-icon>
@@ -99,12 +117,15 @@ export function getHtml(this: MostVisitedElement) {
           </span>
         </div>` : ''}
       <cr-input id="dialogInputName" label="${this.i18n('nameField')}"
+          placeholder="${this.gensideaiBranding ?
+            this.i18n('gensideaiShortcutNamePlaceholder') : ''}"
           .value="${this.dialogTileTitle_}"
           ?readonly="${this.dialogIsReadonly_}"
           spellcheck="false" autofocus
           @value-changed="${this.onDialogTileNameValueChanged_}">
       </cr-input>
       <cr-input id="dialogInputUrl" label="${this.i18n('urlField')}"
+          placeholder="${this.gensideaiBranding ? 'https://example.com' : ''}"
           .value="${this.dialogTileUrl_}"
           ?invalid="${this.dialogTileUrlInvalid_}"
           .errorMessage="${this.dialogTileUrlError_}" spellcheck="false"
@@ -121,7 +142,8 @@ export function getHtml(this: MostVisitedElement) {
       </cr-button>
       <cr-button class="action-button" @click="${this.onSaveClick_}"
           ?disabled="${this.dialogSaveDisabled_}">
-        ${this.i18n('linkDone')}
+        ${this.gensideaiBranding && !this.dialogIsReadonly_ ?
+          this.i18n('gensideaiShortcutSave') : this.i18n('linkDone')}
       </cr-button>
     </div>
   </cr-dialog>

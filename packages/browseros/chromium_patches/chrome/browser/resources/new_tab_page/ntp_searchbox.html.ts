diff --git a/chrome/browser/resources/new_tab_page/ntp_searchbox.html.ts b/chrome/browser/resources/new_tab_page/ntp_searchbox.html.ts
index 4b2228b227..cfb93f9cd0 100644
--- a/chrome/browser/resources/new_tab_page/ntp_searchbox.html.ts
+++ b/chrome/browser/resources/new_tab_page/ntp_searchbox.html.ts
@@ -44,6 +44,17 @@ export function getHtml(this: NtpSearchboxElement) {
       @searchbox-input-files-pasted="${this.onSearchboxInputFilesPasted_}"
       @searchbox-input-text-updated="${this.onSearchboxInputTextUpdated_}"
       @input-focus-changed="${this.onInputFocusChanged}">
+    ${this.gensideaiBranding ? html`
+      <div class="gensideai-search-engine" slot="contextual-entrypoint"
+          title="${this.i18n('gensideaiSearchLabel')}" aria-hidden="true">
+        <svg viewBox="0 0 48 48" focusable="false">
+          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.39 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z"></path>
+          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6C44.4 38.03 46.98 31.89 46.98 24.55Z"></path>
+          <path fill="#FBBC05" d="M10.53 28.59A14.41 14.41 0 0 1 9.75 24c0-1.59.27-3.13.77-4.59l-7.98-6.19A23.86 23.86 0 0 0 0 24c0 3.87.93 7.54 2.56 10.78l7.97-6.19Z"></path>
+          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.8l-7.73-6c-2.15 1.45-4.92 2.3-8.17 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z"></path>
+        </svg>
+      </div>
+    ` : ''}
     ${this.ntpRealboxNextEnabled ? html`
       <div class="contextualEntrypointContainer contextualEntrypointContainerCompact" slot="contextual-entrypoint">
         ${getContextualEntrypointHtml.bind(this)()}
@@ -65,13 +76,42 @@ export function getHtml(this: NtpSearchboxElement) {
         </button>
       </div>
     ` : ''}
-    ${this.showComposeButton_ ? html`
+    ${!this.gensideaiBranding && this.showComposeButton_ ? html`
       <cr-searchbox-compose-button id="composeButton" slot="compose-button"
           ?dynamic="${this.ntpRealboxDynamicAiModeButtonEnabled_}"
           ?has-user-input="${this.hasUserInput_}"
           @compose-click="${this.onComposeClick_}">
       </cr-searchbox-compose-button>
     ` : ''}
+    ${this.gensideaiBranding ? html`
+      <div class="gensideai-search-separator" slot="action-buttons"
+          aria-hidden="true"></div>
+      <button id="gensideaiSearchButton" class="gensideai-search-submit"
+          slot="action-buttons" type="button"
+          title="${this.i18n('gensideaiSearchLabel')}"
+          aria-label="${this.i18n('gensideaiSearchLabel')}"
+          @mousedown="${this.onGensideaiSearchMousedown_}"
+          @keydown="${this.onGensideaiActionKeydown_}"
+          @click="${this.onGensideaiSearchClick_}">
+        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
+            stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
+            aria-hidden="true" focusable="false">
+          <circle cx="10.8" cy="10.8" r="6.5"></circle>
+          <path d="m16 16 5 5"></path>
+        </svg>
+      </button>
+      <button id="gensideaiAiButton" class="gensideai-ai-button"
+          type="button" slot="compose-button"
+          @keydown="${this.onGensideaiActionKeydown_}"
+          @click="${this.onGensideaiAiModeClick_}">
+        <svg class="ai-sparkle" viewBox="0 0 24 24" fill="none"
+            aria-hidden="true" focusable="false">
+          <path d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z"
+              fill="currentColor"></path>
+        </svg>
+        <span>AI 模式</span>
+      </button>
+    ` : ''}
   </cr-searchbox-input>
   <div class="dropdownContainer">
     <cr-searchbox-dropdown id="matches" part="searchbox-dropdown"

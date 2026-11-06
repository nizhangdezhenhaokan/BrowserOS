diff --git a/chrome/browser/resources/new_tab_page/ntp_searchbox.ts b/chrome/browser/resources/new_tab_page/ntp_searchbox.ts
index ab653e49ba..dea27be1a1 100644
--- a/chrome/browser/resources/new_tab_page/ntp_searchbox.ts
+++ b/chrome/browser/resources/new_tab_page/ntp_searchbox.ts
@@ -29,7 +29,7 @@ import {loadTimeData} from '//resources/js/load_time_data.js';
 import {CrLitElement} from '//resources/lit/v3_0/lit.rollup.js';
 import type {PropertyValues} from '//resources/lit/v3_0/lit.rollup.js';
 import {DriveDisclaimerStatus, SideType} from '//resources/mojo/components/omnibox/browser/searchbox.mojom-webui.js';
-import type {DriveUploadError, PageCallbackRouter, PageHandlerInterface, TabInfo} from '//resources/mojo/components/omnibox/browser/searchbox.mojom-webui.js';
+import type {AutocompleteResult, DriveUploadError, PageCallbackRouter, PageHandlerInterface, TabInfo} from '//resources/mojo/components/omnibox/browser/searchbox.mojom-webui.js';
 import type {InputState} from '//resources/mojo/components/omnibox/composebox/composebox_query.mojom-webui.js';
 import {InputType, ModelMode, ToolMode} from '//resources/mojo/components/omnibox/composebox/composebox_query.mojom-webui.js';
 import type {Url} from '//resources/mojo/url/mojom/url.mojom-webui.js';
@@ -76,6 +76,11 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
       //========================================================================
       // Public properties
       //========================================================================
+      gensideaiBranding: {
+        type: Boolean,
+        reflect: true,
+      },
+
       ntpRealboxNextEnabled: {
         type: Boolean,
         reflect: true,
@@ -208,6 +213,7 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
     };
   }
 
+  accessor gensideaiBranding: boolean = false;
   accessor ntpRealboxNextEnabled: boolean = false;
   accessor smartTabSharingVisible: boolean =
       getLoadTimeBoolean('composeboxSmartTabSharingVisible', false);
@@ -271,6 +277,8 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
   private pageHandler_: PageHandlerInterface;
   private autocompleteResultChangedListenerId_: number|null = null;
   private inputStateListenerId_: number|null = null;
+  private pendingGensideaiSearch_: {event: MouseEvent, queryId: number}|null =
+      null;
 
   constructor() {
     performance.mark('searchbox-creation-start');
@@ -318,6 +326,7 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
 
   override disconnectedCallback() {
     super.disconnectedCallback();
+    this.pendingGensideaiSearch_ = null;
 
     if (this.autocompleteResultChangedListenerId_ !== null) {
       this.callbackRouter_.removeListener(
@@ -366,7 +375,7 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
     }
     this.initialInputScrollHeight = this.$.input.scrollHeight;
 
-    if (this.cyclingPlaceholders) {
+    if (this.cyclingPlaceholders && !this.gensideaiBranding) {
       waitForLazyRender().then(async () => {
         const {config} = await this.pageHandler().getPlaceholderConfig();
         const texts = config.texts;
@@ -391,6 +400,9 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
   }
 
   override handleKeyNavigation(e: KeyboardEvent) {
+    if (e.key === 'Escape') {
+      this.pendingGensideaiSearch_ = null;
+    }
     if (this.composeButtonEnabled && e.key === 'Tab' &&
         this.$.input?.lastInput()?.inline &&
         this.$.input === this.shadowRoot.activeElement) {
@@ -428,6 +440,9 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
   }
 
   override onInputWrapperFocusout(e: FocusEvent) {
+    if (!this.getWrapperElement().contains(e.relatedTarget as Node | null)) {
+      this.pendingGensideaiSearch_ = null;
+    }
     super.onInputWrapperFocusout(e);
     this.placeholderCycler_?.start();
   }
@@ -455,6 +470,31 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
     return this.pageHandler_;
   }
 
+  override queryAutocomplete(
+      input: string, preventInlineAutocomplete: boolean = false) {
+    this.pendingGensideaiSearch_ = null;
+    super.queryAutocomplete(input, preventInlineAutocomplete);
+  }
+
+  override clearAutocompleteMatches() {
+    this.pendingGensideaiSearch_ = null;
+    super.clearAutocompleteMatches();
+  }
+
+  override async onAutocompleteResultChanged(result: AutocompleteResult) {
+    await super.onAutocompleteResultChanged(result);
+    const pending = this.pendingGensideaiSearch_;
+    if (!pending || result.queryId !== pending.queryId ||
+        this.isAutocompleteResultStale(result)) {
+      return;
+    }
+
+    if (result.matches[0]?.allowedToBeDefaultMatch) {
+      this.pendingGensideaiSearch_ = null;
+      this.navigateToMatch(0, pending.event);
+    }
+  }
+
   override updateDropdownVisibility(): void {
     if (!this.result) {
       this.dropdownIsVisible = false;
@@ -527,6 +567,41 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
   // Event handlers
   //============================================================================
 
+  protected onGensideaiSearchClick_(e: MouseEvent) {
+    if (!this.$.input.inputElement.value.trim()) {
+      this.focusInput();
+      return;
+    }
+
+    if (this.result && !this.isAutocompleteResultStale(this.result) &&
+        this.selectedMatch) {
+      this.navigateToMatch(this.selectedMatchIndex, e);
+      return;
+    }
+
+    // Use the native controller to resolve searches and URLs. Wait for a fresh
+    // default match when the user clicks before autocomplete has responded.
+    this.queryInputAutocomplete();
+    this.pendingGensideaiSearch_ = {event: e, queryId: this.activeQueryId};
+  }
+
+  protected onGensideaiSearchMousedown_(e: MouseEvent) {
+    e.preventDefault();
+  }
+
+  protected onGensideaiActionKeydown_(e: KeyboardEvent) {
+    if (e.key === 'Enter' || e.key === ' ') {
+      e.stopPropagation();
+    }
+  }
+
+  protected onGensideaiAiModeClick_() {
+    // Cancel pending searches before opening the extension in this tab.
+    this.clearAutocompleteMatches();
+    window.location.assign(
+        'chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm/app.html#/home');
+  }
+
   // Perform animation work in this file (`ntp_searchbox.ts`) since this
   // file owns the animation state while `new_tab_page/app.ts` owns the
   // voice component and its initialization.
@@ -873,6 +948,9 @@ export class NtpSearchboxElement extends NtpSearchboxElementBase implements
   }
 
   protected computePlaceholderText_(placeholderText: string): string {
+    if (this.gensideaiBranding) {
+      return this.i18n('gensideaiSearchPlaceholder');
+    }
     if (placeholderText) {
       return placeholderText;
     }

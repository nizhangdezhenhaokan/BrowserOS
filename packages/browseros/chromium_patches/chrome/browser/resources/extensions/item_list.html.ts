diff --git a/chrome/browser/resources/extensions/item_list.html.ts b/chrome/browser/resources/extensions/item_list.html.ts
index 12e7d9276779bb18fda9d9504e2f97ebd6b23bbe..d032a2c9bad973bf2deb9d5e125a437cd594c770 100644
--- a/chrome/browser/resources/extensions/item_list.html.ts
+++ b/chrome/browser/resources/extensions/item_list.html.ts
@@ -32,9 +32,7 @@ export function getHtml(this: ExtensionsItemListElement) {
 
     <div id="no-items" class="empty-list-message"
         ?hidden="${!this.shouldShowEmptyItemsMessage_()}">
-      <span @click="${this.onNoExtensionsClick_}">
-        $i18nRaw{noExtensionsOrApps}
-      </span>
+      <span>${this.i18n('noExtensionsOrApps')}</span>
     </div>
     <div id="no-search-results" class="empty-list-message"
         ?hidden="${!this.shouldShowEmptySearchMessage_()}">

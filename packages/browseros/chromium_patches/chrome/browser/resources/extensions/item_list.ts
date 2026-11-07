diff --git a/chrome/browser/resources/extensions/item_list.ts b/chrome/browser/resources/extensions/item_list.ts
index 9028f30ff3147da5bfe2ea6cc4e0c87ceb4c3f62..4b9cede330e93da4a3e2961b2a3f0b8256418302 100644
--- a/chrome/browser/resources/extensions/item_list.ts
+++ b/chrome/browser/resources/extensions/item_list.ts
@@ -277,12 +277,6 @@ export class ExtensionsItemListElement extends ExtensionsItemListElementBase {
         this.shownExtensionsCount_ === 0;
   }
 
-  protected onNoExtensionsClick_(e: Event) {
-    if ((e.target as HTMLElement).tagName === 'A') {
-      chrome.metricsPrivate.recordUserAction('Options_GetMoreExtensions');
-    }
-  }
-
   private announceSearchResults_() {
     if (this.computedFilter_) {
       setTimeout(() => {  // Async to allow list to update.

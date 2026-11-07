diff --git a/chrome/browser/resources/extensions/sidebar.ts b/chrome/browser/resources/extensions/sidebar.ts
index 8ef32ca9a18e0bf3210d3b224c3e903295ca4083..5f464c9e6ec9706d59e78255eaab8fb006f9471e 100644
--- a/chrome/browser/resources/extensions/sidebar.ts
+++ b/chrome/browser/resources/extensions/sidebar.ts
@@ -108,20 +108,6 @@ export class ExtensionsSidebarElement extends ExtensionsSidebarElementBase {
     this.fire('close-drawer');
   }
 
-  protected onMoreExtensionsClick_(e: Event) {
-    if ((e.target as HTMLElement).tagName === 'A') {
-      chrome.metricsPrivate.recordUserAction('Options_GetMoreExtensions');
-    }
-  }
-
-  protected computeDiscoverMoreText_(): TrustedHTML {
-    return this.i18nAdvanced('sidebarDiscoverMore', {
-      tags: ['a'],
-      attrs: ['target'],
-      substitutions: [loadTimeData.getString('getMoreExtensionsUrl')],
-    });
-  }
-
   protected computeDocsPromoText_(): TrustedHTML {
     return this.i18nAdvanced('sidebarDocsPromo', {
       tags: ['a'],

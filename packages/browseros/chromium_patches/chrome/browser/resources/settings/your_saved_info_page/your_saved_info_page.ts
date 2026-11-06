diff --git a/chrome/browser/resources/settings/your_saved_info_page/your_saved_info_page.ts b/chrome/browser/resources/settings/your_saved_info_page/your_saved_info_page.ts
index 63f30d2c99cabef415e0cade4b99a569a9049f63..f5eea7e0b5560ffa8755554efdc5df7be30897cc 100644
--- a/chrome/browser/resources/settings/your_saved_info_page/your_saved_info_page.ts
+++ b/chrome/browser/resources/settings/your_saved_info_page/your_saved_info_page.ts
@@ -428,64 +428,35 @@ export class SettingsYourSavedInfoPageElement extends
   override getFocusConfig() {
     const map = new Map();
     if (routes.PAYMENTS) {
-      map.set(routes.PAYMENTS.path, '#paymentManagerButton');
+      map.set(routes.PAYMENTS.path, '#passwordManagerButton');
     }
     if (routes.YOUR_SAVED_INFO_CONTACT_INFO) {
       map.set(
-          routes.YOUR_SAVED_INFO_CONTACT_INFO.path, '#addressesManagerButton');
+          routes.YOUR_SAVED_INFO_CONTACT_INFO.path, '#passwordManagerButton');
     }
     if (routes.YOUR_SAVED_INFO_IDENTITY_DOCS) {
       map.set(
-          routes.YOUR_SAVED_INFO_IDENTITY_DOCS.path, '#identityManagerButton');
+          routes.YOUR_SAVED_INFO_IDENTITY_DOCS.path, '#passwordManagerButton');
     }
     if (routes.YOUR_SAVED_INFO_TRAVEL) {
-      map.set(routes.YOUR_SAVED_INFO_TRAVEL.path, '#travelManagerButton');
+      map.set(routes.YOUR_SAVED_INFO_TRAVEL.path, '#passwordManagerButton');
     }
     if (routes.YOUR_SAVED_INFO_SHOPPING) {
-      map.set(routes.YOUR_SAVED_INFO_SHOPPING.path, '#shoppingManagerButton');
+      map.set(routes.YOUR_SAVED_INFO_SHOPPING.path, '#passwordManagerButton');
     }
     if (routes.SUGGESTIONS_FROM_GEMINI) {
       map.set(
-          routes.SUGGESTIONS_FROM_GEMINI.path, '#suggestionsFromGeminiLinkRow');
+          routes.SUGGESTIONS_FROM_GEMINI.path, '#passwordManagerButton');
     }
     return map;
   }
 
   // SettingsViewMixin implementation.
-  override getAssociatedControlFor(childViewId: string): HTMLElement {
-    let triggerId: string;
-    switch (childViewId) {
-      case 'contactInfo':
-        triggerId = 'addressesManagerButton';
-        break;
-      // <if expr="is_win or is_macosx">
-      case 'passkeys':
-        triggerId = 'passwordManagerButton';
-        break;
-      // </if>
-      case 'payments':
-        triggerId = 'paymentManagerButton';
-        break;
-      case 'identityDocs':
-        triggerId = 'identityManagerButton';
-        break;
-      case 'travel':
-        triggerId = 'travelManagerButton';
-        break;
-      case 'shopping':
-        triggerId = 'shoppingManagerButton';
-        break;
-      case 'suggestionsFromGemini':
-        triggerId = 'suggestionsFromGeminiLinkRow';
-        break;
-      default:
-        assertNotReached(`Unrecognized child view ID: ${childViewId}`);
-    }
-    const control =
-        this.shadowRoot!.querySelector<HTMLElement>(`#${triggerId}`);
-    assert(
-        control,
-        `Failed to find associated control for child '${childViewId}'`);
+  override getAssociatedControlFor(_childViewId: string): HTMLElement {
+    // The password manager is the only entry on the simplified parent page.
+    const control = this.shadowRoot!.querySelector<HTMLElement>(
+        '#passwordManagerButton');
+    assert(control);
     return control;
   }
 

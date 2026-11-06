diff --git a/chrome/browser/resources/settings/autofill_page/autofill_page.ts b/chrome/browser/resources/settings/autofill_page/autofill_page.ts
index 0ba2f73e739b2112f8a0b3c90c8ce58d467e214c..bc37522dad33380176eb626821ca0913bdf2494a 100644
--- a/chrome/browser/resources/settings/autofill_page/autofill_page.ts
+++ b/chrome/browser/resources/settings/autofill_page/autofill_page.ts
@@ -122,55 +122,21 @@ export class SettingsAutofillPageElement extends
   override getFocusConfig() {
     const map = new Map();
     if (routes.PAYMENTS) {
-      map.set(routes.PAYMENTS.path, '#paymentManagerButton');
+      map.set(routes.PAYMENTS.path, '#passwordManagerButton');
     }
     if (routes.ADDRESSES) {
-      map.set(routes.ADDRESSES.path, '#addressesManagerButton');
+      map.set(routes.ADDRESSES.path, '#passwordManagerButton');
     }
 
     return map;
   }
 
   // SettingsViewMixin implementation.
-  override getAssociatedControlFor(childViewId: string): HTMLElement {
-    const ids = [
-      'addresses',
-      'autofillAi',
-      // <if expr="is_win or is_macosx">
-      'passkeys',
-      // </if>
-      'payments',
-    ];
-    assert(ids.includes(childViewId));
-
-    let triggerId: string|null = null;
-    switch (childViewId) {
-      case 'addresses':
-        triggerId = 'addressesManagerButton';
-        break;
-      case 'autofillAi':
-        assert(this.autofillAiAvailable_);
-        triggerId = 'autofillAiManagerButton';
-        break;
-      // <if expr="is_win or is_macosx">
-      case 'passkeys':
-        triggerId = 'passwordManagerButton';
-        break;
-      // </if>
-      case 'payments':
-        triggerId = 'paymentManagerButton';
-        break;
-      default:
-        break;
-    }
-
-    assert(triggerId);
-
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
 }

diff --git a/ui/webui/resources/cr_elements/cr_input/cr_input.html.ts b/ui/webui/resources/cr_elements/cr_input/cr_input.html.ts
index 544b9b3aef..30bf71a674 100644
--- a/ui/webui/resources/cr_elements/cr_input/cr_input.html.ts
+++ b/ui/webui/resources/cr_elements/cr_input/cr_input.html.ts
@@ -9,7 +9,7 @@ import type {CrInputElement} from './cr_input.js';
 export function getHtml(this: CrInputElement) {
   return html`
 <div id="label" class="cr-form-field-label" ?hidden="${!this.label}"
-    aria-hidden="${this.getLabelAriaHidden_() || nothing}">
+    part="label" aria-hidden="${this.getLabelAriaHidden_() || nothing}">
   ${this.label}
 </div>
 <div id="row-container" part="row-container">

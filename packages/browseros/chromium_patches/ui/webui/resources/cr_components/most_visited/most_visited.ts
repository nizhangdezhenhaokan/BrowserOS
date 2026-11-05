diff --git a/ui/webui/resources/cr_components/most_visited/most_visited.ts b/ui/webui/resources/cr_components/most_visited/most_visited.ts
index d05a0595be..6f22141b13 100644
--- a/ui/webui/resources/cr_components/most_visited/most_visited.ts
+++ b/ui/webui/resources/cr_components/most_visited/most_visited.ts
@@ -100,6 +100,7 @@ export class MostVisitedElement extends MostVisitedElementBase {
 
   static override get properties() {
     return {
+      gensideaiBranding: {type: Boolean, reflect: true},
       theme: {type: Object},
       /**
        * If true, renders MV tiles in a single row up to 10 columns wide.
@@ -183,6 +184,7 @@ export class MostVisitedElement extends MostVisitedElementBase {
     };
   }
 
+  accessor gensideaiBranding: boolean = false;
   accessor theme: MostVisitedTheme|null = null;
   accessor reflowOnOverflow: boolean = false;
   accessor singleRow: boolean = false;

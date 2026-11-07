diff --git a/chrome/browser/resources/settings/performance_page/constants.ts b/chrome/browser/resources/settings/performance_page/constants.ts
index e25de9adbd3c37c98de30d296476902e5e31e92a..c4963b2e86d38820e1049fb4f1f784be995cfb3a 100644
--- a/chrome/browser/resources/settings/performance_page/constants.ts
+++ b/chrome/browser/resources/settings/performance_page/constants.ts
@@ -2,6 +2,10 @@
 // Use of this source code is governed by a BSD-style license that can be
 // found in the LICENSE file.
 
+import {parseHtmlSubset} from 'chrome://resources/js/parse_html_subset.js';
+
+import {loadTimeData} from '../i18n_setup.js';
+
 /**
  * Must be kept in sync with the C++ enum of the same name (see
  * chrome/browser/preloading/preloading_prefs.h).
@@ -13,3 +17,11 @@ export enum NetworkPredictionOptions {
   EXTENDED = 3,
   DEFAULT = 1,
 }
+
+/** Returns a performance setting description without help links or their text. */
+export function getPerformanceDescriptionWithoutLinks(key: string): string {
+  const fragment = parseHtmlSubset(
+      loadTimeData.getString(key), undefined, ['id', 'aria-description']);
+  fragment.querySelectorAll('a').forEach(link => link.remove());
+  return fragment.textContent!.trim();
+}

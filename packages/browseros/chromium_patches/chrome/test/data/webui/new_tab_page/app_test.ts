diff --git a/chrome/test/data/webui/new_tab_page/app_test.ts b/chrome/test/data/webui/new_tab_page/app_test.ts
index 1a279391f0..4b05bc7893 100644
--- a/chrome/test/data/webui/new_tab_page/app_test.ts
+++ b/chrome/test/data/webui/new_tab_page/app_test.ts
@@ -47,6 +47,7 @@ suite('NewTabPageAppTest', () => {
 
   suiteSetup(() => {
     Object.assign(window, {webkitSpeechRecognition: MockSpeechRecognition});
+    loadTimeData.overrideValues({gensideaiBranding: false});
   });
   let app: AppElement;
   let customizeButtons: CustomizeButtonsElement;
@@ -170,6 +171,70 @@ suite('NewTabPageAppTest', () => {
     return app.shadowRoot.querySelector<HTMLElement>('#scrim');
   }
 
+  suite('GensideAIBranding', () => {
+    let oneGoogleBarEnabled: boolean;
+
+    suiteSetup(() => {
+      oneGoogleBarEnabled = loadTimeData.getBoolean('oneGoogleBarEnabled');
+      loadTimeData.overrideValues({
+        gensideaiBranding: true,
+        oneGoogleBarEnabled: true,
+      });
+    });
+
+    suiteTeardown(() => {
+      loadTimeData.overrideValues({
+        gensideaiBranding: false,
+        oneGoogleBarEnabled,
+      });
+    });
+
+    test('brand layout retains native search and shortcuts', () => {
+      assertTrue(app.hasAttribute('gensideai-branding'));
+      assertEquals(null, $$(app, 'ntp-logo'));
+      assertEquals(null, $$(app, '.gensideai-wordmark img'));
+      assertEquals(
+          loadTimeData.getString('gensideaiProductName'),
+          $$(app, 'h1')!.textContent);
+      assertEquals(
+          loadTimeData.getString('gensideaiProductName'),
+          $$(app, '#logo')!.getAttribute('aria-label'));
+      assertTrue(!!$$(app, 'ntp-searchbox'));
+      assertTrue(!!$$(app, 'cr-most-visited'));
+      assertEquals(null, $$(app, '#drawer'));
+      assertEquals(null, $$(app, '#oneGoogleBar'));
+      assertEquals(null, $$(app, '#oneGoogleBarScrim'));
+    });
+
+    test('customize opens the native side panel', () => {
+      getCustomizeButton().click();
+      assertDeepEquals(
+          [
+            true,
+            CustomizeChromeSection.kUnspecified,
+            SidePanelOpenTrigger.kNewTabPage,
+          ],
+          customizeButtonsHandler.getArgs(
+              'setCustomizeChromeSidePanelVisible')[0]);
+    });
+
+    for (const isDark of [false, true]) {
+      test(`native theme is applied with isDark=${isDark}`, async () => {
+        const theme = createTheme({isDark});
+        callbackRouterRemote.setTheme(theme);
+        await callbackRouterRemote.$.flushForTesting();
+        await microtasksFinished();
+        assertEquals(
+            theme.backgroundColor.value,
+            (await backgroundManager.whenCalled('setBackgroundColor')).value);
+        assertEquals(isDark, app.$.searchbox.hasAttribute('is-dark'));
+        assertEquals(
+            loadTimeData.getString('gensideaiProductName'),
+            $$(app, '.gensideai-wordmark h1')!.textContent);
+      });
+    }
+  });
+
   suite('Misc', () => {
     suiteSetup(() => {
       loadTimeData.overrideValues({

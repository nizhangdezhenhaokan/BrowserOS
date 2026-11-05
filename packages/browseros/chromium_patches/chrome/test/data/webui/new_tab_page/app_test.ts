diff --git a/chrome/test/data/webui/new_tab_page/app_test.ts b/chrome/test/data/webui/new_tab_page/app_test.ts
index 1a279391f0..a7f2fbf522 100644
--- a/chrome/test/data/webui/new_tab_page/app_test.ts
+++ b/chrome/test/data/webui/new_tab_page/app_test.ts
@@ -47,6 +47,7 @@ suite('NewTabPageAppTest', () => {
 
   suiteSetup(() => {
     Object.assign(window, {webkitSpeechRecognition: MockSpeechRecognition});
+    loadTimeData.overrideValues({gensideaiBranding: false});
   });
   let app: AppElement;
   let customizeButtons: CustomizeButtonsElement;
@@ -170,6 +171,53 @@ suite('NewTabPageAppTest', () => {
     return app.shadowRoot.querySelector<HTMLElement>('#scrim');
   }
 
+  suite('GensideAIBranding', () => {
+    suiteSetup(() => {
+      loadTimeData.overrideValues({gensideaiBranding: true});
+    });
+
+    suiteTeardown(() => {
+      loadTimeData.overrideValues({gensideaiBranding: false});
+    });
+
+    test('brand layout retains native search and shortcuts', () => {
+      assertTrue(app.hasAttribute('gensideai-branding'));
+      assertEquals(null, $$(app, 'ntp-logo'));
+      const logo = $$<HTMLImageElement>(app, '.gensideai-mark')!;
+      assertEquals('icons/gensideai_logo.png', logo.getAttribute('src'));
+      assertEquals('GensideAI', $$(app, 'h1')!.textContent);
+      assertTrue(!!$$(app, 'ntp-searchbox'));
+      assertTrue(!!$$(app, 'cr-most-visited'));
+      assertEquals(null, $$(app, '#drawer'));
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
+        assertTrue(!!$$(app, '.gensideai-mark'));
+      });
+    }
+  });
+
   suite('Misc', () => {
     suiteSetup(() => {
       loadTimeData.overrideValues({

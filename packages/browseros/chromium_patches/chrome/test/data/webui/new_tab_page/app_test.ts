diff --git a/chrome/test/data/webui/new_tab_page/app_test.ts b/chrome/test/data/webui/new_tab_page/app_test.ts
index 1a279391f0..3673e047f9 100644
--- a/chrome/test/data/webui/new_tab_page/app_test.ts
+++ b/chrome/test/data/webui/new_tab_page/app_test.ts
@@ -47,6 +47,7 @@ suite('NewTabPageAppTest', () => {
 
   suiteSetup(() => {
     Object.assign(window, {webkitSpeechRecognition: MockSpeechRecognition});
+    loadTimeData.overrideValues({gensideaiBranding: false});
   });
   let app: AppElement;
   let customizeButtons: CustomizeButtonsElement;
@@ -170,6 +171,100 @@ suite('NewTabPageAppTest', () => {
     return app.shadowRoot.querySelector<HTMLElement>('#scrim');
   }
 
+  suite('GensideAIBranding', () => {
+    let oneGoogleBarEnabled: boolean;
+    let productName: string;
+
+    suiteSetup(() => {
+      oneGoogleBarEnabled = loadTimeData.getBoolean('oneGoogleBarEnabled');
+      productName = loadTimeData.getString('gensideaiProductName');
+      loadTimeData.overrideValues({
+        gensideaiBranding: true,
+        gensideaiProductName: '智慧小财神',
+        oneGoogleBarEnabled: true,
+      });
+    });
+
+    suiteTeardown(() => {
+      loadTimeData.overrideValues({
+        gensideaiBranding: false,
+        gensideaiProductName: productName,
+        oneGoogleBarEnabled,
+      });
+    });
+
+    test('brand layout retains native search and shortcuts', () => {
+      assertTrue(app.hasAttribute('gensideai-branding'));
+      assertEquals(null, $$(app, 'ntp-logo'));
+      assertTrue($$(app, '.gensideai-wordmark h1')!.hasAttribute(
+          'brush-wordmark'));
+      assertEquals(
+          loadTimeData.getString('gensideaiProductName'),
+          $$(app, '.gensideai-wordmark h1 span')!.textContent);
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
+    test('a different product name uses the text heading', async () => {
+      loadTimeData.overrideValues({gensideaiProductName: 'Test browser'});
+      try {
+        await recreateApp();
+        const heading = $$(app, '.gensideai-wordmark h1')!;
+        assertFalse(heading.hasAttribute('brush-wordmark'));
+        assertEquals('Test browser', heading.querySelector('span')!.textContent);
+      } finally {
+        loadTimeData.overrideValues({gensideaiProductName: '智慧小财神'});
+      }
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
+        assertTrue($$(app, '#content')!.hasAttribute('gensideai-default-theme'));
+        assertEquals(isDark, $$(app, '#content')!.hasAttribute('gensideai-dark'));
+        assertEquals(
+            loadTimeData.getString('gensideaiProductName'),
+            $$(app, '.gensideai-wordmark h1 span')!.textContent);
+      });
+    }
+
+    test('native wallpaper takes precedence over the brand background',
+         async () => {
+           const theme = createTheme();
+           theme.backgroundImage = createBackgroundImage('https://example.com');
+           callbackRouterRemote.setTheme(theme);
+           await callbackRouterRemote.$.flushForTesting();
+           await microtasksFinished();
+           assertFalse(
+               $$(app, '#content')!.hasAttribute('gensideai-default-theme'));
+         });
+  });
+
   suite('Misc', () => {
     suiteSetup(() => {
       loadTimeData.overrideValues({

diff --git a/chrome/test/data/webui/new_tab_page/searchbox_ntp_test.ts b/chrome/test/data/webui/new_tab_page/searchbox_ntp_test.ts
index b93a6203d2..c0deaa0f5f 100644
--- a/chrome/test/data/webui/new_tab_page/searchbox_ntp_test.ts
+++ b/chrome/test/data/webui/new_tab_page/searchbox_ntp_test.ts
@@ -83,6 +83,133 @@ async function setupRealboxTest(): Promise<{
   return {realbox, testProxy, testMetricsReporterProxy};
 }
 
+suite('GensideAISearchboxTest', () => {
+  let realbox: NtpSearchboxElement;
+  let testProxy: TestSearchboxBrowserProxy;
+
+  setup(async () => {
+    loadTimeData.overrideValues({
+      gensideaiSearchPlaceholder: 'Search Google or enter a URL',
+      gensideaiSearchLabel: 'Google Search',
+    });
+    ({realbox, testProxy} = await setupRealboxTest());
+    realbox.gensideaiBranding = true;
+    await microtasksFinished();
+    testProxy.handler.reset();
+  });
+
+  async function typeInput(text: string) {
+    realbox.$.input.inputElement.value = text;
+    realbox.$.input.inputElement.dispatchEvent(new InputEvent('input'));
+    await microtasksFinished();
+  }
+
+  function searchButton(): HTMLButtonElement {
+    return realbox.shadowRoot.querySelector<HTMLButtonElement>(
+        '#gensideaiSearchButton')!;
+  }
+
+  test(
+      'search button opens the native URL match with click modifiers',
+      async () => {
+        await typeInput('https://example.com/');
+        const match = createSearchMatchForTesting({
+          allowedToBeDefaultMatch: true,
+          isSearchType: false,
+          destinationUrl: {url: 'https://example.com/'},
+          fillIntoEdit: 'https://example.com/',
+        });
+        testProxy.callbackRouterRemote.autocompleteResultChanged(
+            createAutocompleteResultForTesting({
+              queryId: realbox.activeQueryId,
+              input: 'https://example.com/',
+              matches: [match],
+            }));
+        await microtasksFinished();
+
+        searchButton().dispatchEvent(new MouseEvent('click', {ctrlKey: true}));
+        const navigation =
+            await testProxy.handler.whenCalled('openAutocompleteMatch');
+        assertEquals('https://example.com/', navigation.url.url);
+        assertTrue(navigation.ctrlKey);
+        assertFalse(navigation.viaKeyboard);
+      });
+
+  test(
+      'early click waits for fresh autocomplete and ignores stale results',
+      async () => {
+        await typeInput('gensideai');
+        const staleQueryId = realbox.activeQueryId;
+        searchButton().click();
+        const queryId = realbox.activeQueryId;
+        assertNotEquals(staleQueryId, queryId);
+        const match =
+            createSearchMatchForTesting({allowedToBeDefaultMatch: true});
+        testProxy.callbackRouterRemote.autocompleteResultChanged(
+            createAutocompleteResultForTesting({
+              queryId: staleQueryId,
+              input: 'gensideai',
+              matches: [match],
+            }));
+        await microtasksFinished();
+        assertEquals(
+            0, testProxy.handler.getCallCount('openAutocompleteMatch'));
+
+        testProxy.callbackRouterRemote.autocompleteResultChanged(
+            createAutocompleteResultForTesting({
+              queryId,
+              input: 'gensideai',
+              matches: [match],
+            }));
+        await microtasksFinished();
+        assertEquals(
+            1, testProxy.handler.getCallCount('openAutocompleteMatch'));
+      });
+
+  test(
+      'early click keeps waiting across empty autocomplete results',
+      async () => {
+        await typeInput('gensideai');
+        searchButton().click();
+        const queryId = realbox.activeQueryId;
+        testProxy.callbackRouterRemote.autocompleteResultChanged(
+            createAutocompleteResultForTesting({
+              queryId,
+              input: 'gensideai',
+              matches: [],
+            }));
+        await microtasksFinished();
+        assertEquals(
+            0, testProxy.handler.getCallCount('openAutocompleteMatch'));
+
+        testProxy.callbackRouterRemote.autocompleteResultChanged(
+            createAutocompleteResultForTesting({
+              queryId,
+              input: 'gensideai',
+              matches: [createSearchMatchForTesting(
+                  {allowedToBeDefaultMatch: true})],
+            }));
+        await microtasksFinished();
+        assertEquals(
+            1, testProxy.handler.getCallCount('openAutocompleteMatch'));
+      });
+
+  test('editing after an early click cancels pending navigation', async () => {
+    await typeInput('old query');
+    searchButton().click();
+    await typeInput('new query');
+    testProxy.callbackRouterRemote.autocompleteResultChanged(
+        createAutocompleteResultForTesting({
+          queryId: realbox.activeQueryId,
+          input: 'new query',
+          matches:
+              [createSearchMatchForTesting({allowedToBeDefaultMatch: true})],
+        }));
+    await microtasksFinished();
+    assertEquals(0, testProxy.handler.getCallCount('openAutocompleteMatch'));
+  });
+});
+
 suite('SearchboxTest', () => {
   let realbox: NtpSearchboxElement;
   let testProxy: TestSearchboxBrowserProxy;

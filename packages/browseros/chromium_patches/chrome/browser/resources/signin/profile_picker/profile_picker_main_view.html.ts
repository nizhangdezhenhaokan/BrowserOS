diff --git a/chrome/browser/resources/signin/profile_picker/profile_picker_main_view.html.ts b/chrome/browser/resources/signin/profile_picker/profile_picker_main_view.html.ts
index 98634cdd2cb0646cbdf06314697eb2d20d9fd7b8..34e4618e668d548c1a124b159752adfce30f65fa 100644
--- a/chrome/browser/resources/signin/profile_picker/profile_picker_main_view.html.ts
+++ b/chrome/browser/resources/signin/profile_picker/profile_picker_main_view.html.ts
@@ -15,7 +15,7 @@ ${isGlicVersion() ? html`
 ` : ''}
 <div class="flex-container">
   <div class="title-container">
-    <img id="pickerLogo" @click="${this.onProductLogoClick_}"
+    <img id="pickerLogo" hidden @click="${this.onProductLogoClick_}"
         src="picker_logo.svg" role="presentation">
     <h1 class="title" .innerHTML="${this.getTitle_()}"></h1>
     <div class="subtitle" .innerHTML="${this.getSubtitle_()}"></div>

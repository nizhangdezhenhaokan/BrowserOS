diff --git a/chrome/browser/resources/settings/about_page/about_page.ts b/chrome/browser/resources/settings/about_page/about_page.ts
index dd9d93e518b3665fa3745bf03cbc126804f55e65..d0a6e38275f242e5fcda8b8e260f60fb03ac6133 100644
--- a/chrome/browser/resources/settings/about_page/about_page.ts
+++ b/chrome/browser/resources/settings/about_page/about_page.ts
@@ -162,10 +162,15 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
       this.showRelaunch_ = this.checkStatus_(UpdateStatus.NEARLY_UPDATED);
     }

-    if (changedPrivateProperties.has('showRelaunch_')) {
+    if (changedPrivateProperties.has('showRelaunch_') ||
+        changedPrivateProperties.has('currentUpdateStatusEvent_') ||
+        changedPrivateProperties.has('obsoleteSystemInfo_')) {
       // Hide the button container if all buttons are hidden, otherwise the
       // container displays an unwanted border (see separator class).
       this.showButtonContainer_ = this.showRelaunch_;
+      // <if expr="is_win">
+      this.showButtonContainer_ ||= this.shouldShowCheckForUpdates_();
+      // </if>
     }
   }
   // </if>
@@ -221,9 +226,33 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
     event.stopPropagation();
   }

-  protected onHelpClick_() {
-    this.aboutBrowserProxy_.openHelpPage();
+  // <if expr="is_win">
+  protected shouldShowCheckForUpdates_(): boolean {
+    return !this.obsoleteSystemInfo_.endOfLine &&
+        !this.checkStatus_(UpdateStatus.DISABLED) &&
+        !this.checkStatus_(UpdateStatus.DISABLED_BY_ADMIN) &&
+        !this.checkStatus_(UpdateStatus.NEARLY_UPDATED);
+  }
+
+  protected isCheckForUpdatesDisabled_(): boolean {
+    return this.checkStatus_(UpdateStatus.CHECKING) ||
+        this.checkStatus_(UpdateStatus.UPDATING) ||
+        this.checkStatus_(UpdateStatus.NEED_PERMISSION_TO_UPDATE);
+  }
+
+  protected onCheckForUpdatesClick_() {
+    if (!this.shouldShowCheckForUpdates_() ||
+        this.isCheckForUpdatesDisabled_()) {
+      return;
+    }
+    this.currentUpdateStatusEvent_ = {
+      status: UpdateStatus.CHECKING,
+      progress: 0,
+      message: '',
+    };
+    this.aboutBrowserProxy_.refreshUpdateStatus();
   }
+  // </if>

   protected onRelaunchClick_() {
     this.performRestart(RestartType.RELAUNCH);
@@ -251,7 +280,13 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
       case UpdateStatus.NEARLY_UPDATED:
         return this.i18nAdvanced('aboutUpgradeRelaunch');
       case UpdateStatus.UPDATED:
+        if (this.currentUpdateStatusEvent_!.message) {
+          return sanitizeInnerHtml(this.currentUpdateStatusEvent_!.message);
+        }
         return this.i18nAdvanced('aboutUpgradeUpToDate');
       case UpdateStatus.UPDATING:
+        if (this.currentUpdateStatusEvent_!.message) {
+          return sanitizeInnerHtml(this.currentUpdateStatusEvent_!.message);
+        }
         assert(typeof this.currentUpdateStatusEvent_!.progress === 'number');
         const progressPercent = this.currentUpdateStatusEvent_!.progress + '%';

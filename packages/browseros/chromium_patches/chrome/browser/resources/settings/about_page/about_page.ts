diff --git a/chrome/browser/resources/settings/about_page/about_page.ts b/chrome/browser/resources/settings/about_page/about_page.ts
index dd9d93e518b3665fa3745bf03cbc126804f55e65..9abe404b02de7401edb27de26698db1ba4243982 100644
--- a/chrome/browser/resources/settings/about_page/about_page.ts
+++ b/chrome/browser/resources/settings/about_page/about_page.ts
@@ -129,6 +129,10 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
   protected accessor feedbackAllowedPref_:
       chrome.settingsPrivate.PrefObject<boolean>|undefined;

+  // <if expr="is_win">
+  private hasReceivedUpdateStatus_: boolean = false;
+  // </if>
+
   private aboutBrowserProxy_: AboutPageBrowserProxy =
       AboutPageBrowserProxyImpl.getInstance();

@@ -162,10 +166,15 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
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
@@ -189,10 +198,17 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
         'promotion-state-changed',
         this.onPromoteUpdaterStatusChanged_.bind(this));
     // </if>
+    // Opening About on Windows only subscribes to status changes. The user
+    // starts a check explicitly with the Check for updates button.
+    // <if expr="not is_win">
     this.aboutBrowserProxy_.refreshUpdateStatus();
+    // </if>
   }

   private onUpdateStatusChanged_(event: UpdateStatusChangedEvent) {
+    // <if expr="is_win">
+    this.hasReceivedUpdateStatus_ = true;
+    // </if>
     this.currentUpdateStatusEvent_ = event;
   }
   // </if>
@@ -221,10 +237,38 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
     event.stopPropagation();
   }

-  protected onHelpClick_() {
-    this.aboutBrowserProxy_.openHelpPage();
+  // <if expr="is_win">
+  protected shouldShowCheckForUpdates_(): boolean {
+    if (this.obsoleteSystemInfo_.endOfLine ||
+        this.checkStatus_(UpdateStatus.NEARLY_UPDATED)) {
+      return false;
+    }
+    // DISABLED is also the initial placeholder, before any status is received.
+    return !this.hasReceivedUpdateStatus_ ||
+        (!this.checkStatus_(UpdateStatus.DISABLED) &&
+         !this.checkStatus_(UpdateStatus.DISABLED_BY_ADMIN));
+  }
+
+  protected isCheckForUpdatesDisabled_(): boolean {
+    return this.checkStatus_(UpdateStatus.CHECKING) ||
+        this.checkStatus_(UpdateStatus.UPDATING) ||
+        this.checkStatus_(UpdateStatus.NEED_PERMISSION_TO_UPDATE);
   }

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
+  }
+  // </if>
+
   protected onRelaunchClick_() {
     this.performRestart(RestartType.RELAUNCH);
   }
@@ -251,7 +295,13 @@ export class SettingsAboutPageElement extends SettingsAboutPageElementBase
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

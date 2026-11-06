diff --git a/chrome/browser/resources/password_manager/settings_section.ts b/chrome/browser/resources/password_manager/settings_section.ts
index 7eb79b6553dbbdb5a09010cef7c7c9ad7909e262..0ef0ea23ff8332a6337f66350b6383826dbed9c2 100644
--- a/chrome/browser/resources/password_manager/settings_section.ts
+++ b/chrome/browser/resources/password_manager/settings_section.ts
@@ -56,10 +56,6 @@ export interface SettingsSectionElement {
   };
 }
 
-const PASSWORD_MANAGER_ADD_SHORTCUT_ELEMENT_ID =
-    'PasswordManagerUI::kAddShortcutElementId';
-const PASSWORD_MANAGER_ADD_SHORTCUT_CUSTOM_EVENT_ID =
-    'PasswordManagerUI::kAddShortcutCustomEventId';
 export const PASSWORD_MANAGER_ACCOUNT_STORE_TOGGLE_ELEMENT_ID =
     'PasswordManagerUI::kAccountStoreToggleElementId';
 
@@ -155,13 +151,6 @@ export class SettingsSectionElement extends SettingsSectionElementBase {
         value: '',
       },
 
-      canAddShortcut_: {
-        type: Boolean,
-        value() {
-          return loadTimeData.getBoolean('canAddShortcut');
-        },
-      },
-
       isPasswordManagerPinAvailable_: {
         type: Boolean,
         value: false,
@@ -225,7 +214,6 @@ export class SettingsSectionElement extends SettingsSectionElementBase {
   declare private passwordManagerDisabled_: boolean;
   declare private hasPasswordsToExport_: boolean;
   declare private isAutomatedPasswordChangeVisible_: boolean;
-  declare private canAddShortcut_: boolean;
   declare private trustedVaultBannerState_: TrustedVaultBannerState;
   declare private movePasswordsLabel_: string;
   declare private isPasswordManagerPinAvailable_: boolean;
@@ -386,25 +374,6 @@ export class SettingsSectionElement extends SettingsSectionElementBase {
     }
   }
 
-  private onShortcutBannerDomChanged_() {
-    const addShortcutBanner = this.root!.querySelector('#addShortcutBanner');
-    if (addShortcutBanner) {
-      this.registerHelpBubble(
-          PASSWORD_MANAGER_ADD_SHORTCUT_ELEMENT_ID, addShortcutBanner);
-    }
-  }
-
-  private onAddShortcutClick_() {
-    this.notifyHelpBubbleAnchorCustomEvent(
-        PASSWORD_MANAGER_ADD_SHORTCUT_ELEMENT_ID,
-        PASSWORD_MANAGER_ADD_SHORTCUT_CUSTOM_EVENT_ID,
-    );
-    // TODO(crbug.com/40236982): Record metrics on all entry points usage.
-    // TODO(crbug.com/40236982): Hide the button for users after the shortcut is
-    // installed.
-    PasswordManagerImpl.getInstance().showAddShortcutDialog();
-  }
-
   /**
    * Fires an event that should delete the blocked password entry.
    */

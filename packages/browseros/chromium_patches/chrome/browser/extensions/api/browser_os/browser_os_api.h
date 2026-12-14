diff --git a/chrome/browser/extensions/api/browser_os/browser_os_api.h b/chrome/browser/extensions/api/browser_os/browser_os_api.h
new file mode 100644
index 0000000000..24799cba69
--- /dev/null
+++ b/chrome/browser/extensions/api/browser_os/browser_os_api.h
@@ -0,0 +1,244 @@
+// Copyright 2024 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_EXTENSIONS_API_BROWSER_OS_BROWSER_OS_API_H_
+#define CHROME_BROWSER_EXTENSIONS_API_BROWSER_OS_BROWSER_OS_API_H_
+
+#include <optional>
+#include <string>
+
+#include "base/values.h"
+#include "extensions/browser/extension_function.h"
+#include "ui/shell_dialogs/select_file_dialog.h"
+
+namespace extensions::api {
+
+class BrowserOSGetHarnessConnectionFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.getHarnessConnection",
+                             BROWSER_OS_GETHARNESSCONNECTION)
+
+ protected:
+  ~BrowserOSGetHarnessConnectionFunction() override = default;
+  ResponseAction Run() override;
+
+ private:
+  void OnConnection(std::optional<base::DictValue> connection);
+};
+
+class BrowserOSGetTemporaryCredentialContextFunction
+    : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.getTemporaryCredentialContext",
+                             BROWSER_OS_GETTEMPORARYCREDENTIALCONTEXT)
+ protected:
+  ~BrowserOSGetTemporaryCredentialContextFunction() override = default;
+  ResponseAction Run() override;
+};
+class BrowserOSGetTemporaryCredentialRequestFunction
+    : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.getTemporaryCredentialRequest",
+                             BROWSER_OS_GETTEMPORARYCREDENTIALREQUEST)
+ protected:
+  ~BrowserOSGetTemporaryCredentialRequestFunction() override = default;
+  ResponseAction Run() override;
+};
+class BrowserOSSubmitTemporaryCredentialsFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.submitTemporaryCredentials",
+                             BROWSER_OS_SUBMITTEMPORARYCREDENTIALS)
+ protected:
+  ~BrowserOSSubmitTemporaryCredentialsFunction() override = default;
+  ResponseAction Run() override;
+};
+class BrowserOSProvideTemporaryCredentialsFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.provideTemporaryCredentials",
+                             BROWSER_OS_PROVIDETEMPORARYCREDENTIALS)
+ protected:
+  ~BrowserOSProvideTemporaryCredentialsFunction() override = default;
+  ResponseAction Run() override;
+};
+class BrowserOSCancelTemporaryCredentialRequestFunction
+    : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.cancelTemporaryCredentialRequest",
+                             BROWSER_OS_CANCELTEMPORARYCREDENTIALREQUEST)
+ protected:
+  ~BrowserOSCancelTemporaryCredentialRequestFunction() override = default;
+  ResponseAction Run() override;
+};
+class BrowserOSClearTemporaryCredentialsFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.clearTemporaryCredentials",
+                             BROWSER_OS_CLEARTEMPORARYCREDENTIALS)
+ protected:
+  ~BrowserOSClearTemporaryCredentialsFunction() override = default;
+  ResponseAction Run() override;
+};
+
+class BrowserOSChooseHarnessWorkspaceFunction
+    : public ExtensionFunction,
+      public ui::SelectFileDialog::Listener {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.chooseHarnessWorkspace",
+                             BROWSER_OS_CHOOSEHARNESSWORKSPACE)
+
+  BrowserOSChooseHarnessWorkspaceFunction();
+
+  void FileSelected(const ui::SelectedFileInfo& file, int index) override;
+  void FileSelectionCanceled() override;
+
+ protected:
+  ~BrowserOSChooseHarnessWorkspaceFunction() override;
+  ResponseAction Run() override;
+
+ private:
+  void OnDirectoryIdentity(base::FilePath root,
+                           std::optional<std::string> identity);
+  void OnWorkspace(std::optional<base::DictValue> result);
+
+  std::string host_epoch_;
+  scoped_refptr<ui::SelectFileDialog> select_file_dialog_;
+};
+
+class BrowserOSRevokeHarnessWorkspaceFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.revokeHarnessWorkspace",
+                             BROWSER_OS_REVOKEHARNESSWORKSPACE)
+
+ protected:
+  ~BrowserOSRevokeHarnessWorkspaceFunction() override = default;
+  ResponseAction Run() override;
+
+ private:
+  void OnRevoked(std::optional<base::DictValue> result);
+};
+
+class BrowserOSGrantHarnessBrowserSnapshotFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.grantHarnessBrowserSnapshot",
+                             BROWSER_OS_GRANTHARNESSBROWSERSNAPSHOT)
+
+ protected:
+  ~BrowserOSGrantHarnessBrowserSnapshotFunction() override = default;
+  ResponseAction Run() override;
+
+ private:
+  void OnGrant(std::optional<base::DictValue> result);
+};
+
+class BrowserOSGetPrefFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.getPref", BROWSER_OS_GETPREF)
+
+  BrowserOSGetPrefFunction() = default;
+
+ protected:
+  ~BrowserOSGetPrefFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+class BrowserOSSetPrefFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.setPref", BROWSER_OS_SETPREF)
+
+  BrowserOSSetPrefFunction() = default;
+
+ protected:
+  ~BrowserOSSetPrefFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+class BrowserOSLogMetricFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.logMetric", BROWSER_OS_LOGMETRIC)
+
+  BrowserOSLogMetricFunction() = default;
+
+ protected:
+  ~BrowserOSLogMetricFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+class BrowserOSGetVersionNumberFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.getVersionNumber",
+                             BROWSER_OS_GETVERSIONNUMBER)
+
+  BrowserOSGetVersionNumberFunction() = default;
+
+ protected:
+  ~BrowserOSGetVersionNumberFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+class BrowserOSGetBrowserosVersionNumberFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.getBrowserosVersionNumber",
+                             BROWSER_OS_GETBROWSEROSVERSIONNUMBER)
+
+  BrowserOSGetBrowserosVersionNumberFunction() = default;
+
+ protected:
+  ~BrowserOSGetBrowserosVersionNumberFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+class BrowserOSChoosePathFunction : public ExtensionFunction,
+                                    public ui::SelectFileDialog::Listener {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.choosePath", BROWSER_OS_CHOOSEPATH)
+
+  BrowserOSChoosePathFunction();
+  BrowserOSChoosePathFunction(const BrowserOSChoosePathFunction&) = delete;
+  BrowserOSChoosePathFunction& operator=(const BrowserOSChoosePathFunction&) =
+      delete;
+
+  // ui::SelectFileDialog::Listener:
+  void FileSelected(const ui::SelectedFileInfo& file, int index) override;
+  void FileSelectionCanceled() override;
+
+ protected:
+  ~BrowserOSChoosePathFunction() override;
+
+  ResponseAction Run() override;
+
+ private:
+  scoped_refptr<ui::SelectFileDialog> select_file_dialog_;
+};
+
+class BrowserOSShowToastFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.showToast", BROWSER_OS_SHOWTOAST)
+
+  BrowserOSShowToastFunction() = default;
+
+ protected:
+  ~BrowserOSShowToastFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+class BrowserOSShowInfoBarFunction : public ExtensionFunction {
+ public:
+  DECLARE_EXTENSION_FUNCTION("browserOS.showInfoBar", BROWSER_OS_SHOWINFOBAR)
+
+  BrowserOSShowInfoBarFunction() = default;
+
+ protected:
+  ~BrowserOSShowInfoBarFunction() override = default;
+
+  ResponseAction Run() override;
+};
+
+}  // namespace extensions::api
+
+#endif  // CHROME_BROWSER_EXTENSIONS_API_BROWSER_OS_BROWSER_OS_API_H_

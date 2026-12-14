diff --git a/chrome/browser/extensions/api/browser_os/browser_os_api.cc b/chrome/browser/extensions/api/browser_os/browser_os_api.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/extensions/api/browser_os/browser_os_api.cc
@@ -0,0 +1,740 @@
+// Copyright 2024 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/extensions/api/browser_os/browser_os_api.h"
+
+#include <algorithm>
+#include <memory>
+#include <optional>
+#include <string>
+#include <utility>
+
+#include "base/files/file_util.h"
+#include "base/functional/bind.h"
+#include "base/logging.h"
+#include "base/no_destructor.h"
+#include "base/scoped_observation.h"
+#include "base/strings/utf_string_conversions.h"
+#include "base/time/time.h"
+#include "base/values.h"
+#include "base/version_info/version_info.h"
+#include "build/build_config.h"
+#include "chrome/browser/browser_process.h"
+#include "chrome/browser/browseros/core/browseros_constants.h"
+#include "chrome/browser/browseros/core/browseros_prefs.h"
+#include "chrome/browser/browseros/core/temporary_credentials.h"
+#include "chrome/browser/browseros/metrics/browseros_metrics.h"
+#include "chrome/browser/browseros/server/browseros_server_manager.h"
+#include "chrome/browser/browseros/server/browseros_server_prefs.h"
+#include "chrome/browser/infobars/confirm_infobar_creator.h"
+#include "chrome/browser/extensions/extension_tab_util.h"
+#include "chrome/browser/platform_util.h"
+#include "chrome/browser/profiles/profile.h"
+#include "chrome/browser/ui/browser_window/public/browser_collection_observer.h"
+#include "chrome/browser/ui/browser_window/public/browser_window_features.h"
+#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
+#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
+#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
+#include "chrome/browser/ui/select_file_policy/chrome_select_file_policy.h"
+#include "chrome/browser/ui/tabs/tab_strip_model.h"
+#include "chrome/browser/ui/toasts/api/toast_id.h"
+#include "chrome/browser/ui/toasts/toast_controller.h"
+#include "chrome/common/extensions/api/browser_os.h"
+#include "components/infobars/content/content_infobar_manager.h"
+#include "components/infobars/core/infobar.h"
+#include "components/infobars/core/infobar_delegate.h"
+#include "components/infobars/core/simple_alert_infobar_delegate.h"
+#include "components/prefs/pref_service.h"
+#include "content/public/browser/render_frame_host.h"
+#include "content/public/browser/web_contents.h"
+#include "extensions/browser/extension_registry.h"
+#include "extensions/common/extension.h"
+#include "ui/shell_dialogs/selected_file_info.h"
+
+#if BUILDFLAG(IS_WIN)
+#include "base/task/thread_pool.h"
+#endif
+
+namespace extensions {
+namespace api {
+
+namespace {
+
+class CredentialWindowObserver : public BrowserCollectionObserver {
+ public:
+  CredentialWindowObserver() {
+    if (auto* collection = GlobalBrowserCollection::GetInstance()) {
+      observation_.Observe(collection);
+    }
+  }
+  void OnBrowserClosed(BrowserWindowInterface* closing) override {
+    bool remaining = false;
+    GlobalBrowserCollection::GetInstance()->ForEach(
+        [&](BrowserWindowInterface* browser) {
+          if (browser != closing &&
+              browser->GetProfile() == closing->GetProfile()) {
+            remaining = true;
+          }
+          return true;
+        });
+    if (!remaining) {
+      browseros::TemporaryCredentials::Get().ClearOwner(closing->GetProfile());
+    }
+  }
+
+ private:
+  base::ScopedObservation<GlobalBrowserCollection, BrowserCollectionObserver>
+      observation_{this};
+};
+
+void ObserveCredentialWindows() {
+  static base::NoDestructor<CredentialWindowObserver> observer;
+}
+
+constexpr char kHarnessWorkspaceUnavailable[] =
+    "Harness workspace is unavailable";
+
+constexpr char kHarnessBrowserGrantUnavailable[] =
+    "Harness browser snapshot grant is unavailable";
+
+constexpr char kLegacyTemporaryCredentialsUnavailable[] =
+    "Temporary credentials are unavailable in Native mode";
+
+#if BUILDFLAG(IS_WIN)
+bool IsTrustedHarnessExtension(content::BrowserContext* context,
+                               const Extension* extension) {
+  return context && extension &&
+         extension->id() == browseros::kAgentExtensionId &&
+         browseros::IsActiveBrowserOSExtension(extension->id()) &&
+         extension->location() == mojom::ManifestLocation::kExternalComponent &&
+         ExtensionRegistry::Get(context)->enabled_extensions().GetByID(
+             extension->id()) == extension;
+}
+
+#endif
+
+constexpr char kCollectionServiceStatusPreference[] =
+    "browseros.collection_service.status";
+
+bool IsLegacyServerEndpointPreference(const std::string& name) {
+  return name == browseros_server::kCDPServerPort ||
+         name == browseros_server::kMCPServerPort ||
+         name == browseros_server::kProxyPort ||
+         name == browseros_server::kProxyHttpsPort ||
+         name == browseros_server::kServerPort ||
+         name == browseros_server::kRestartServerRequested ||
+         name == browseros_server::kAllowRemoteInMCP;
+}
+
+PrefService* FindPrefService(const std::string& pref_name, Profile* profile) {
+  // 原生 Host 的持久主体由 Chromium 持有，通用扩展偏好接口不可读写。
+  if (pref_name == browseros::prefs::kHarnessNativeProfileId) {
+    return nullptr;
+  }
+  // Native 启动期间和失败后都保留旧配置在磁盘，仅关闭扩展入口。
+  if ((IsLegacyServerEndpointPreference(pref_name) ||
+       pref_name == kCollectionServiceStatusPreference) &&
+      browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return nullptr;
+  }
+
+  PrefService* local_state = g_browser_process->local_state();
+  if (local_state && local_state->FindPreference(pref_name)) {
+    return local_state;
+  }
+
+  PrefService* profile_prefs = profile->GetPrefs();
+  if (profile_prefs && profile_prefs->FindPreference(pref_name)) {
+    return profile_prefs;
+  }
+
+  return nullptr;
+}
+
+std::string GetPrefTypeName(const base::Value* value) {
+  switch (value->type()) {
+    case base::Value::Type::BOOLEAN:
+      return "boolean";
+    case base::Value::Type::INTEGER:
+    case base::Value::Type::DOUBLE:
+      return "number";
+    case base::Value::Type::STRING:
+      return "string";
+    case base::Value::Type::LIST:
+      return "list";
+    case base::Value::Type::DICT:
+      return "dictionary";
+    default:
+      return "unknown";
+  }
+}
+
+}  // namespace
+
+ExtensionFunction::ResponseAction BrowserOSGetHarnessConnectionFunction::Run() {
+#if BUILDFLAG(IS_WIN)
+  // Manifest ID 可由公开公钥计算，只有内置 BrowserOS 安装来源能取票。
+  if (!IsTrustedHarnessExtension(browser_context(), extension())) {
+    return RespondNow(Error("Harness connection is unavailable"));
+  }
+  if (browseros::BrowserOSServerManager::GetInstance()->RequestNativeClientConnection(
+          browser_context(), extension_id(),
+          base::BindOnce(&BrowserOSGetHarnessConnectionFunction::OnConnection, this))) {
+    return RespondLater();
+  }
+#endif
+  return RespondNow(Error("Harness connection is unavailable"));
+}
+
+BrowserOSChooseHarnessWorkspaceFunction::
+    BrowserOSChooseHarnessWorkspaceFunction() = default;
+
+BrowserOSChooseHarnessWorkspaceFunction::
+    ~BrowserOSChooseHarnessWorkspaceFunction() {
+  if (select_file_dialog_) {
+    select_file_dialog_->ListenerDestroyed();
+  }
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSChooseHarnessWorkspaceFunction::Run() {
+#if BUILDFLAG(IS_WIN)
+  if (!user_gesture() ||
+      !IsTrustedHarnessExtension(browser_context(), extension())) {
+    return RespondNow(Error(kHarnessWorkspaceUnavailable));
+  }
+  auto* contents = GetSenderWebContents();
+  auto epoch =
+      browseros::BrowserOSServerManager::GetInstance()->NativeWorkspaceEpoch(
+          browser_context());
+  if (!contents || !epoch) {
+    return RespondNow(Error(kHarnessWorkspaceUnavailable));
+  }
+  host_epoch_ = std::move(*epoch);
+  select_file_dialog_ = ui::SelectFileDialog::Create(
+      this, std::make_unique<ChromeSelectFilePolicy>(contents));
+  if (!select_file_dialog_) {
+    return RespondNow(Error(kHarnessWorkspaceUnavailable));
+  }
+  AddRef();  // 选择器持有裸 Listener，完成路径与取消路径都释放。
+  select_file_dialog_->SelectFile(
+      ui::SelectFileDialog::SELECT_FOLDER, {}, {}, nullptr, 0, {},
+      platform_util::GetTopLevel(contents->GetNativeView()));
+  return did_respond() ? AlreadyResponded() : RespondLater();
+#else
+  return RespondNow(Error(kHarnessWorkspaceUnavailable));
+#endif
+}
+
+void BrowserOSChooseHarnessWorkspaceFunction::FileSelected(
+    const ui::SelectedFileInfo& file,
+    int index) {
+#if BUILDFLAG(IS_WIN)
+  if (IsTrustedHarnessExtension(browser_context(), extension()) &&
+      file.local_path.IsAbsolute() && !file.url && !file.virtual_path &&
+      file.local_path == file.file_path &&
+      base::ThreadPool::PostTaskAndReplyWithResult(
+          FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE},
+          base::BindOnce(&browseros::ReadNativeWorkspaceDirectoryIdentity,
+                         file.local_path),
+          base::BindOnce(
+              &BrowserOSChooseHarnessWorkspaceFunction::OnDirectoryIdentity,
+              base::WrapRefCounted(this), file.local_path))) {
+    Release();
+    return;
+  }
+#endif
+  Respond(Error(kHarnessWorkspaceUnavailable));
+  Release();
+}
+
+void BrowserOSChooseHarnessWorkspaceFunction::FileSelectionCanceled() {
+  Respond(NoArguments());
+  Release();
+}
+
+void BrowserOSChooseHarnessWorkspaceFunction::OnDirectoryIdentity(
+    base::FilePath root,
+    std::optional<std::string> identity) {
+#if BUILDFLAG(IS_WIN)
+  if (identity && IsTrustedHarnessExtension(browser_context(), extension()) &&
+      browseros::BrowserOSServerManager::GetInstance()->GrantNativeWorkspace(
+          browser_context(), host_epoch_, root, *identity,
+          base::BindOnce(&BrowserOSChooseHarnessWorkspaceFunction::OnWorkspace,
+                         base::WrapRefCounted(this)))) {
+    return;
+  }
+#endif
+  Respond(Error(kHarnessWorkspaceUnavailable));
+}
+
+void BrowserOSChooseHarnessWorkspaceFunction::OnWorkspace(
+    std::optional<base::DictValue> result) {
+#if BUILDFLAG(IS_WIN)
+  if (result && IsTrustedHarnessExtension(browser_context(), extension())) {
+    Respond(WithArguments(std::move(*result)));
+    return;
+  }
+#endif
+  Respond(Error(kHarnessWorkspaceUnavailable));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSRevokeHarnessWorkspaceFunction::Run() {
+#if BUILDFLAG(IS_WIN)
+  auto params = browser_os::RevokeHarnessWorkspace::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  if (user_gesture() &&
+      IsTrustedHarnessExtension(browser_context(), extension()) &&
+      browseros::BrowserOSServerManager::GetInstance()->RevokeNativeWorkspace(
+          browser_context(), params->workspace_id,
+          base::BindOnce(&BrowserOSRevokeHarnessWorkspaceFunction::OnRevoked,
+                         base::WrapRefCounted(this)))) {
+    return RespondLater();
+  }
+#endif
+  return RespondNow(Error(kHarnessWorkspaceUnavailable));
+}
+
+void BrowserOSRevokeHarnessWorkspaceFunction::OnRevoked(
+    std::optional<base::DictValue> result) {
+#if BUILDFLAG(IS_WIN)
+  if (result && IsTrustedHarnessExtension(browser_context(), extension())) {
+    Respond(WithArguments(result->FindBool("revoked").value_or(false)));
+    return;
+  }
+#endif
+  Respond(Error(kHarnessWorkspaceUnavailable));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSGrantHarnessBrowserSnapshotFunction::Run() {
+#if BUILDFLAG(IS_WIN)
+  auto params = browser_os::GrantHarnessBrowserSnapshot::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  auto* requester = render_frame_host();
+  if (!user_gesture() || !requester || !requester->IsInPrimaryMainFrame() ||
+      !IsTrustedHarnessExtension(browser_context(), extension())) {
+    return RespondNow(Error(kHarnessBrowserGrantUnavailable));
+  }
+  // 只从当前普通 Profile 的实际窗口查找用户选中的 Tab。
+  WindowController* window = nullptr;
+  content::WebContents* tab = nullptr;
+  if (ExtensionTabUtil::GetTabById(params->tab_id, browser_context(),
+                                   /*include_incognito=*/false, &window, &tab,
+                                   /*tab_index=*/nullptr) &&
+      window &&
+      browseros::BrowserOSServerManager::GetInstance()
+          ->RequestNativeSnapshotGrant(
+              browser_context(), tab, requester,
+              base::BindOnce(
+                  &BrowserOSGrantHarnessBrowserSnapshotFunction::OnGrant,
+                  base::WrapRefCounted(this)))) {
+    return RespondLater();
+  }
+#endif
+  return RespondNow(Error(kHarnessBrowserGrantUnavailable));
+}
+
+void BrowserOSGrantHarnessBrowserSnapshotFunction::OnGrant(
+    std::optional<base::DictValue> result) {
+#if BUILDFLAG(IS_WIN)
+  if (result && IsTrustedHarnessExtension(browser_context(), extension())) {
+    Respond(WithArguments(std::move(*result)));
+    return;
+  }
+#endif
+  Respond(Error(kHarnessBrowserGrantUnavailable));
+}
+
+void BrowserOSGetHarnessConnectionFunction::OnConnection(
+    std::optional<base::DictValue> connection) {
+  if (connection && browser_context() &&
+      ExtensionRegistry::Get(browser_context())->enabled_extensions().GetByID(
+          extension_id()) == extension()) {
+    Respond(WithArguments(std::move(*connection)));
+  } else {
+    Respond(Error("Harness connection is unavailable"));
+  }
+}
+
+ExtensionFunction::ResponseAction BrowserOSGetPrefFunction::Run() {
+  std::optional<browser_os::GetPref::Params> params =
+      browser_os::GetPref::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+
+  Profile* profile = Profile::FromBrowserContext(browser_context());
+  PrefService* prefs = FindPrefService(params->name, profile);
+
+  if (!prefs) {
+    return RespondNow(Error("Preference not found: " + params->name));
+  }
+
+  browser_os::PrefObject pref_obj;
+  pref_obj.key = params->name;
+
+  const base::Value* value = prefs->GetUserPrefValue(params->name);
+  if (!value) {
+    value = prefs->GetDefaultPrefValue(params->name);
+  }
+
+  pref_obj.type = GetPrefTypeName(value);
+  pref_obj.value = value->Clone();
+
+  return RespondNow(
+      ArgumentList(browser_os::GetPref::Results::Create(pref_obj)));
+}
+
+ExtensionFunction::ResponseAction BrowserOSSetPrefFunction::Run() {
+  std::optional<browser_os::SetPref::Params> params =
+      browser_os::SetPref::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+
+  if (params->name == kCollectionServiceStatusPreference) {
+    return RespondNow(Error("Collection service status is read-only"));
+  }
+
+  // Security: only allow modifying browseros.* prefs
+  if (!params->name.starts_with("browseros.")) {
+    return RespondNow(Error("Only browseros.* preferences can be modified"));
+  }
+
+  Profile* profile = Profile::FromBrowserContext(browser_context());
+  PrefService* prefs = FindPrefService(params->name, profile);
+
+  if (!prefs) {
+    return RespondNow(Error("Preference not found: " + params->name));
+  }
+
+  prefs->Set(params->name, params->value);
+
+  return RespondNow(ArgumentList(browser_os::SetPref::Results::Create(true)));
+}
+
+ExtensionFunction::ResponseAction BrowserOSLogMetricFunction::Run() {
+  std::optional<browser_os::LogMetric::Params> params =
+      browser_os::LogMetric::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+
+  const std::string& event_name = params->event_name;
+
+  // Add "extension." prefix to distinguish from native events
+  std::string prefixed_event = "extension." + event_name;
+
+  if (params->properties.has_value()) {
+    // The properties parameter is a Properties struct with
+    // additional_properties member
+    base::DictValue properties =
+        params->properties->additional_properties.Clone();
+
+    properties.Set("extension_id", extension_id());
+
+    browseros_metrics::BrowserOSMetrics::Log(prefixed_event,
+                                             std::move(properties));
+  } else {
+    base::DictValue properties;
+    properties.Set("extension_id", extension_id());
+    browseros_metrics::BrowserOSMetrics::Log(prefixed_event,
+                                             std::move(properties));
+  }
+
+  return RespondNow(NoArguments());
+}
+
+ExtensionFunction::ResponseAction BrowserOSGetVersionNumberFunction::Run() {
+  std::string version = std::string(version_info::GetVersionNumber());
+
+  return RespondNow(
+      ArgumentList(browser_os::GetVersionNumber::Results::Create(version)));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSGetBrowserosVersionNumberFunction::Run() {
+  std::string version = std::string(version_info::GetBrowserOSVersionNumber());
+
+  return RespondNow(ArgumentList(
+      browser_os::GetBrowserosVersionNumber::Results::Create(version)));
+}
+
+namespace {
+
+constexpr char kCouldNotShowSelectFileDialogError[] =
+    "Could not show file dialog";
+
+ui::SelectFileDialog::Type GetDialogType(
+    const std::optional<browser_os::SelectionType>& type) {
+  if (type.has_value() && *type == browser_os::SelectionType::kFolder) {
+    return ui::SelectFileDialog::SELECT_FOLDER;
+  }
+  return ui::SelectFileDialog::SELECT_OPEN_FILE;
+}
+
+}  // namespace
+
+BrowserOSChoosePathFunction::BrowserOSChoosePathFunction() = default;
+
+BrowserOSChoosePathFunction::~BrowserOSChoosePathFunction() {
+  // Clean up pending file dialogs to prevent callbacks to a destroyed object.
+  if (select_file_dialog_.get()) {
+    select_file_dialog_->ListenerDestroyed();
+  }
+}
+
+ExtensionFunction::ResponseAction BrowserOSChoosePathFunction::Run() {
+  std::optional<browser_os::ChoosePath::Params> params =
+      browser_os::ChoosePath::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+
+  content::WebContents* web_contents = GetSenderWebContents();
+  if (!web_contents) {
+    return RespondNow(Error(kCouldNotShowSelectFileDialogError));
+  }
+
+  ui::SelectFileDialog::Type dialog_type =
+      ui::SelectFileDialog::SELECT_OPEN_FILE;
+  std::u16string title;
+  base::FilePath starting_path;
+
+  if (params->options) {
+    dialog_type = GetDialogType(params->options->type);
+
+    if (params->options->title) {
+      title = base::UTF8ToUTF16(*params->options->title);
+    }
+
+    if (params->options->starting_directory) {
+      starting_path =
+          base::FilePath::FromUTF8Unsafe(*params->options->starting_directory);
+      // Validate path exists; if not, use empty path (OS default)
+      if (!base::DirectoryExists(starting_path)) {
+        starting_path = base::FilePath();
+      }
+    }
+  }
+
+  gfx::NativeWindow owning_window =
+      platform_util::GetTopLevel(web_contents->GetNativeView());
+
+  select_file_dialog_ = ui::SelectFileDialog::Create(
+      this, std::make_unique<ChromeSelectFilePolicy>(web_contents));
+
+  select_file_dialog_->SelectFile(
+      dialog_type, title, starting_path,
+      nullptr,                       // file_types
+      0,                             // file_type_index
+      base::FilePath::StringType(),  // default_extension
+      owning_window);
+
+  // prevent destruction while dialog is showing
+  AddRef();
+  return RespondLater();
+}
+
+void BrowserOSChoosePathFunction::FileSelected(const ui::SelectedFileInfo& file,
+                                               int index) {
+  browser_os::SelectedPath result;
+  result.path = file.path().AsUTF8Unsafe();
+  result.name = file.path().BaseName().AsUTF8Unsafe();
+
+  Respond(ArgumentList(browser_os::ChoosePath::Results::Create(result)));
+  Release();
+}
+
+void BrowserOSChoosePathFunction::FileSelectionCanceled() {
+  // Return null to indicate cancellation (not an error)
+  base::ListValue results;
+  results.Append(base::Value());
+  Respond(ArgumentList(std::move(results)));
+  Release();
+}
+
+ExtensionFunction::ResponseAction BrowserOSShowToastFunction::Run() {
+  std::optional<browser_os::ShowToast::Params> params =
+      browser_os::ShowToast::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+
+  if (params->message.empty()) {
+    return RespondNow(Error("Toast message must not be empty"));
+  }
+
+  Profile* profile = Profile::FromBrowserContext(browser_context());
+  ProfileBrowserCollection* browser_collection =
+      ProfileBrowserCollection::GetForProfile(profile);
+  BrowserWindowInterface* browser =
+      browser_collection ? browser_collection->GetLastActiveBrowser() : nullptr;
+  if (!browser) {
+    return RespondNow(Error("No active browser window"));
+  }
+
+  ToastController* toast_controller = browser->GetFeatures().toast_controller();
+  if (!toast_controller) {
+    return RespondNow(Error("Toast controller unavailable"));
+  }
+
+  ToastParams toast_params(ToastId::kBrowserOSToast);
+  toast_params.body_string_override = base::UTF8ToUTF16(params->message);
+  if (params->duration_ms) {
+    constexpr int kMinDurationMs = 1000;
+    constexpr int kMaxDurationMs = 30000;
+    toast_params.timeout_override = base::Milliseconds(
+        std::clamp(*params->duration_ms, kMinDurationMs, kMaxDurationMs));
+  }
+
+  const bool shown = toast_controller->MaybeShowToast(std::move(toast_params));
+  return RespondNow(
+      ArgumentList(browser_os::ShowToast::Results::Create(shown)));
+}
+
+// Bridges chrome.browserOS.showInfoBar to Chrome's tab-scoped alert infobar.
+ExtensionFunction::ResponseAction BrowserOSShowInfoBarFunction::Run() {
+  std::optional<browser_os::ShowInfoBar::Params> params =
+      browser_os::ShowInfoBar::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+
+  if (params->message.empty()) {
+    return RespondNow(Error("InfoBar message must not be empty"));
+  }
+
+  Profile* profile = Profile::FromBrowserContext(browser_context());
+  ProfileBrowserCollection* browser_collection =
+      ProfileBrowserCollection::GetForProfile(profile);
+  BrowserWindowInterface* browser =
+      browser_collection ? browser_collection->GetLastActiveBrowser() : nullptr;
+  if (!browser) {
+    return RespondNow(Error("No active browser window"));
+  }
+
+  content::WebContents* contents =
+      browser->GetTabStripModel()->GetActiveWebContents();
+  if (!contents) {
+    return RespondNow(Error("No active tab"));
+  }
+
+  infobars::ContentInfoBarManager* infobar_manager =
+      infobars::ContentInfoBarManager::FromWebContents(contents);
+  if (!infobar_manager) {
+    return RespondNow(Error("InfoBar manager unavailable"));
+  }
+
+  const bool shown =
+      infobar_manager->AddInfoBar(
+          CreateConfirmInfoBar(std::make_unique<SimpleAlertInfoBarDelegate>(
+              infobars::InfoBarDelegate::BROWSEROS_EXTENSION_INFOBAR_DELEGATE,
+              nullptr, base::UTF8ToUTF16(params->message),
+              /*auto_expire=*/true, /*should_animate=*/true,
+              /*closeable=*/true))) != nullptr;
+
+  return RespondNow(
+      ArgumentList(browser_os::ShowInfoBar::Results::Create(shown)));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSGetTemporaryCredentialContextFunction::Run() {
+  if (extension_id() != browseros::kAgentExtensionId) {
+    return RespondNow(
+        Error("Only the bundled agent may access temporary credentials"));
+  }
+  // Native 启动时在接触旧凭据表或注册窗口观察器之前拒绝。
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return RespondNow(Error(kLegacyTemporaryCredentialsUnavailable));
+  }
+  ObserveCredentialWindows();
+  return RespondNow(
+      WithArguments(browseros::TemporaryCredentials::Get().ContextForOwner(
+          Profile::FromBrowserContext(browser_context()))));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSGetTemporaryCredentialRequestFunction::Run() {
+  if (extension_id() != browseros::kAgentExtensionId) {
+    return RespondNow(Error("Access denied"));
+  }
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return RespondNow(Error(kLegacyTemporaryCredentialsUnavailable));
+  }
+  auto params =
+      browser_os::GetTemporaryCredentialRequest::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  auto info = browseros::TemporaryCredentials::Get().PendingForOwner(
+      Profile::FromBrowserContext(browser_context()), params->conversation_id);
+  if (!info) {
+    return RespondNow(NoArguments());
+  }
+  browser_os::TemporaryCredentialRequest request;
+  request.request_id = info->request_id;
+  request.conversation_id = info->conversation_id;
+  request.skill_id = info->skill_id;
+  request.service_name = "财务取数及审核";
+  return RespondNow(ArgumentList(
+      browser_os::GetTemporaryCredentialRequest::Results::Create(request)));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSSubmitTemporaryCredentialsFunction::Run() {
+  if (extension_id() != browseros::kAgentExtensionId) {
+    return RespondNow(Error("Access denied"));
+  }
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return RespondNow(Error(kLegacyTemporaryCredentialsUnavailable));
+  }
+  auto params = browser_os::SubmitTemporaryCredentials::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  const bool accepted = browseros::TemporaryCredentials::Get().Submit(
+      Profile::FromBrowserContext(browser_context()), params->request_id,
+      std::move(params->account), std::move(params->password));
+  return RespondNow(WithArguments(accepted));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSProvideTemporaryCredentialsFunction::Run() {
+  if (extension_id() != browseros::kAgentExtensionId) {
+    return RespondNow(Error("Access denied"));
+  }
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return RespondNow(Error(kLegacyTemporaryCredentialsUnavailable));
+  }
+  auto params = browser_os::ProvideTemporaryCredentials::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  ObserveCredentialWindows();
+  const bool accepted = browseros::TemporaryCredentials::Get().Provide(
+      Profile::FromBrowserContext(browser_context()), params->skill_id,
+      std::move(params->account), std::move(params->password));
+  return RespondNow(WithArguments(accepted));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSCancelTemporaryCredentialRequestFunction::Run() {
+  if (extension_id() != browseros::kAgentExtensionId) {
+    return RespondNow(Error("Access denied"));
+  }
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return RespondNow(Error(kLegacyTemporaryCredentialsUnavailable));
+  }
+  auto params =
+      browser_os::CancelTemporaryCredentialRequest::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  return RespondNow(
+      WithArguments(browseros::TemporaryCredentials::Get().CancelForOwner(
+          Profile::FromBrowserContext(browser_context()), params->request_id)));
+}
+
+ExtensionFunction::ResponseAction
+BrowserOSClearTemporaryCredentialsFunction::Run() {
+  if (extension_id() != browseros::kAgentExtensionId) {
+    return RespondNow(Error("Access denied"));
+  }
+  if (browseros::BrowserOSServerManager::UsesNativeHostMode()) {
+    return RespondNow(Error(kLegacyTemporaryCredentialsUnavailable));
+  }
+  auto params = browser_os::ClearTemporaryCredentials::Params::Create(args());
+  EXTENSION_FUNCTION_VALIDATE(params);
+  auto& store = browseros::TemporaryCredentials::Get();
+  store.ClearConversation(
+      store.ContextForOwner(Profile::FromBrowserContext(browser_context())),
+      params->conversation_id);
+  return RespondNow(WithArguments(true));
+}
+
+}  // namespace api
+}  // namespace extensions

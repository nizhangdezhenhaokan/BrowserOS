diff --git a/chrome/browser/guest_view/recorder_password_client.cc b/chrome/browser/guest_view/recorder_password_client.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/guest_view/recorder_password_client.cc
@@ -0,0 +1,240 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/guest_view/recorder_password_client.h"
+
+#include <memory>
+#include <string>
+#include <utility>
+
+#include "base/functional/bind.h"
+#include "base/memory/weak_ptr.h"
+#include "base/strings/utf_string_conversions.h"
+#include "chrome/browser/browseros/core/browseros_constants.h"
+#include "chrome/browser/password_manager/chrome_password_manager_client.h"
+#include "components/constrained_window/constrained_window_views.h"
+#include "components/password_manager/core/browser/password_form_manager_for_ui.h"
+#include "components/password_manager/core/browser/password_manager_interface.h"
+#include "components/password_manager/core/common/password_manager_constants.h"
+#include "content/public/browser/browser_context.h"
+#include "content/public/browser/render_frame_host.h"
+#include "content/public/browser/security_principal.h"
+#include "content/public/browser/site_instance.h"
+#include "content/public/browser/storage_partition_config.h"
+#include "content/public/browser/web_contents.h"
+#include "extensions/browser/guest_view/web_view/web_view_guest.h"
+#include "extensions/common/constants.h"
+#include "ui/base/interaction/element_identifier.h"
+#include "ui/base/models/dialog_model.h"
+#include "ui/views/widget/widget.h"
+#include "url/origin.h"
+
+namespace browseros {
+namespace {
+
+using extensions::WebViewGuest;
+using password_manager::PasswordFormManagerForUI;
+DEFINE_LOCAL_ELEMENT_IDENTIFIER_VALUE(kLoginNote);
+DEFINE_LOCAL_ELEMENT_IDENTIFIER_VALUE(kNoteTooLong);
+
+// Both the extension document and partition are selected by the embedder.
+// The remote page cannot opt itself into password saving.
+WebViewGuest* GetRecorderGuest(content::WebContents* contents) {
+  auto* frame = contents->GetPrimaryMainFrame();
+  auto* guest = WebViewGuest::FromRenderFrameHost(frame);
+  auto* owner_frame = guest ? guest->owner_rfh() : nullptr;
+  if (!owner_frame || !owner_frame->IsInPrimaryMainFrame()) {
+    return nullptr;
+  }
+  const GURL& owner = owner_frame->GetLastCommittedURL();
+  const auto& partition = frame->GetSiteInstance()
+                              ->GetSecurityPrincipal()
+                              .GetStoragePartitionConfig();
+  if (!owner.SchemeIs(extensions::kExtensionScheme) ||
+      owner.host() != kAgentExtensionId || owner.path() != "/app.html" ||
+      owner.ref().substr(0, owner.ref().find('?')) != "/skill-recorder" ||
+      partition.in_memory() ||
+      partition.partition_domain() != kAgentExtensionId ||
+      partition.partition_name() != "browseros-automation-recorder") {
+    return nullptr;
+  }
+  return guest;
+}
+
+class NoteDialog : public ui::DialogModelDelegate {
+ public:
+  explicit NoteDialog(base::OnceCallback<void(const std::u16string&)> save)
+      : save_(std::move(save)) {}
+
+  bool Accept() {
+    const auto& note = dialog_model()->GetTextfieldByUniqueId(kLoginNote)->text();
+    if (note.size() > password_manager::constants::kMaxPasswordNoteLength) {
+      dialog_model()->SetVisible(kNoteTooLong, true);
+      return false;
+    }
+    std::move(save_).Run(note);
+    return true;
+  }
+
+ private:
+  base::OnceCallback<void(const std::u16string&)> save_;
+};
+
+class RecorderPasswordClient final : public ChromePasswordManagerClient {
+ public:
+  explicit RecorderPasswordClient(content::WebContents* contents)
+      : ChromePasswordManagerClient(contents) {}
+  ~RecorderPasswordClient() override { ClearPrompt(); }
+
+  void Connect(WebViewGuest* guest) {
+    guest->SetRecorderPasswordSavingCallback(base::BindRepeating(
+        &RecorderPasswordClient::SetRecording, weak_factory_.GetWeakPtr()));
+  }
+
+  bool IsPasswordSavingOnly() const override { return true; }
+
+  bool IsFillingEnabled(const url::Origin&,
+                        base::optional_ref<const GURL>) const override {
+    return false;
+  }
+  bool IsSavingAndFillingEnabled(
+      const url::Origin& origin,
+      base::optional_ref<const GURL> url) const override {
+    return recording_ && origin.GetURL().SchemeIsHTTPOrHTTPS() &&
+           GetRecorderGuest(web_contents()) &&
+           ChromePasswordManagerClient::IsSavingAndFillingEnabled(origin, url);
+  }
+
+  bool PromptUserToSaveOrUpdatePassword(
+      std::unique_ptr<PasswordFormManagerForUI> form, bool update) override {
+    if (!Eligible(*form) || pending_) {
+      return false;
+    }
+    auto* owner = GetRecorderGuest(web_contents())->owner_web_contents();
+    const auto& credential = form->GetPendingCredentials();
+    const GURL& login_url = form->GetURL();
+    GURL::Replacements omit_private_parts;
+    omit_private_parts.ClearUsername();
+    omit_private_parts.ClearPassword();
+    omit_private_parts.ClearQuery();
+    omit_private_parts.ClearRef();
+    const auto display_url = login_url.ReplaceComponents(omit_private_parts);
+    const auto prompt_id = ++prompt_id_;
+    auto delegate = std::make_unique<NoteDialog>(base::BindOnce(
+        &RecorderPasswordClient::Save, weak_factory_.GetWeakPtr(), prompt_id));
+    auto* dialog = delegate.get();
+    auto model =
+        ui::DialogModel::Builder(std::move(delegate))
+            .SetTitle(update ? u"更新密码管理器中的登录信息"
+                             : u"保存到密码管理器")
+            .AddParagraph(
+                ui::DialogModelLabel(base::UTF8ToUTF16(display_url.spec())),
+                u"登录地址")
+            .AddParagraph(ui::DialogModelLabel(credential.username_value),
+                          u"用户名")
+            .AddTextfield(kLoginNote, u"此网站的登录备注（可选）",
+                          credential.GetNoteWithEmptyUniqueDisplayName())
+            .AddParagraph(
+                ui::DialogModelLabel(u"请将备注缩短至 1000 个字符以内。"),
+                std::u16string(), kNoteTooLong)
+            .AddOkButton(base::BindRepeating(&NoteDialog::Accept,
+                                             base::Unretained(dialog)),
+                         ui::DialogModel::Button::Params().SetLabel(u"保存"))
+            .AddCancelButton(
+                base::DoNothing(),
+                ui::DialogModel::Button::Params().SetLabel(u"取消"))
+            .SetDialogDestroyingCallback(
+                base::BindOnce(&RecorderPasswordClient::Dismissed,
+                               weak_factory_.GetWeakPtr(), prompt_id))
+            .Build();
+    model->SetVisible(kNoteTooLong, false);
+    pending_ = std::move(form);
+    auto* widget = constrained_window::ShowWebModal(std::move(model), owner);
+    if (!widget) {
+      pending_.reset();
+      return false;
+    }
+    widget_ = widget->GetWeakPtr();
+    return true;
+  }
+
+ private:
+  bool Eligible(const PasswordFormManagerForUI& form) const {
+    if (!form.IsFetchCompleted() || form.IsBlocklisted()) {
+      return false;
+    }
+    const auto& credential = form.GetPendingCredentials();
+    const auto origin = url::Origin::Create(form.GetURL());
+    return !credential.username_value.empty() &&
+           !credential.password_value.empty() &&
+           origin.IsSameOriginWith(credential.url) &&
+           IsSavingAndFillingEnabled(origin, form.GetURL());
+  }
+
+  void SetRecording(bool recording) {
+    if (recording_ == recording) {
+      return;
+    }
+    recording_ = recording;
+    if (!recording_) {
+      ClearPrompt();
+      GetPasswordManager()->DropFormManagers();
+    }
+  }
+
+  void Save(unsigned int prompt_id, const std::u16string& note) {
+    if (prompt_id != prompt_id_) {
+      return;
+    }
+    auto form = std::move(pending_);
+    if (!form || !Eligible(*form)) {
+      return;
+    }
+    if (note ==
+        form->GetPendingCredentials().GetNoteWithEmptyUniqueDisplayName()) {
+      form->Save();
+    } else {
+      form->SaveWithNote(note);
+    }
+  }
+
+  void Dismissed(unsigned int prompt_id) {
+    if (prompt_id == prompt_id_) {
+      pending_.reset();
+      widget_.reset();
+    }
+  }
+
+  void ClearPrompt() {
+    ++prompt_id_;
+    pending_.reset();
+    if (widget_) {
+      widget_->Close();
+      widget_.reset();
+    }
+  }
+
+  bool recording_ = false;
+  unsigned int prompt_id_ = 0;
+  std::unique_ptr<PasswordFormManagerForUI> pending_;
+  base::WeakPtr<views::Widget> widget_;
+  base::WeakPtrFactory<RecorderPasswordClient> weak_factory_{this};
+};
+
+}  // namespace
+
+void MaybeAttachRecorderPasswordClient(content::WebContents* contents) {
+  if (!IsBrowserOSProduct() || contents->GetBrowserContext()->IsOffTheRecord() ||
+      ChromePasswordManagerClient::FromWebContents(contents)) {
+    return;
+  }
+  if (auto* guest = GetRecorderGuest(contents)) {
+    auto client = std::make_unique<RecorderPasswordClient>(contents);
+    client->Connect(guest);
+    contents->SetUserData(ChromePasswordManagerClient::UserDataKey(),
+                          std::move(client));
+  }
+}
+
+}  // namespace browseros

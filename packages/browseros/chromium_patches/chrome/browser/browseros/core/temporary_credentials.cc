diff --git a/chrome/browser/browseros/core/temporary_credentials.cc b/chrome/browser/browseros/core/temporary_credentials.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/core/temporary_credentials.cc
@@ -0,0 +1,324 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/core/temporary_credentials.h"
+
+#include <algorithm>
+
+#include "base/json/json_reader.h"
+#include "base/json/json_writer.h"
+#include "base/no_destructor.h"
+#include "base/strings/string_util.h"
+#include "base/uuid.h"
+#include "third_party/boringssl/src/include/openssl/mem.h"
+
+namespace browseros {
+
+namespace {
+bool ValidCredentials(const std::string& account, const std::string& password) {
+  return !account.empty() && !password.empty() && account.size() <= 1024 &&
+         password.size() <= 4096 && base::IsStringUTF8(account) &&
+         base::IsStringUTF8(password) &&
+         account.find('\0') == std::string::npos &&
+         password.find('\0') == std::string::npos;
+}
+}  // namespace
+
+void WipeCredentialString(std::string& value) {
+  if (!value.empty()) {
+    OPENSSL_cleanse(value.data(), value.size());
+  }
+  value.clear();
+}
+
+TemporaryCredentials& TemporaryCredentials::Get() {
+  static base::NoDestructor<TemporaryCredentials> instance;
+  return *instance;
+}
+
+TemporaryCredentials::TemporaryCredentials() = default;
+TemporaryCredentials::~TemporaryCredentials() = default;
+TemporaryCredentials::Entry::~Entry() {
+  revoked->store(true);
+  WipeCredentialString(account);
+  WipeCredentialString(password);
+}
+
+bool TemporaryCredentials::IsSupportedSkill(const std::string& skill) {
+  return skill == "trigger-finance-audit";
+}
+
+std::string TemporaryCredentials::ContextForOwner(const void* owner) {
+  if (!owner) {
+    return {};
+  }
+  for (const auto& [context, candidate] : contexts_) {
+    if (candidate == owner) {
+      return context;
+    }
+  }
+  const std::string context =
+      base::Uuid::GenerateRandomV4().AsLowercaseString();
+  contexts_[context] = owner;
+  return context;
+}
+
+void TemporaryCredentials::ExpirePending() {
+  for (auto& [id, entry] : entries_) {
+    if (entry->info.status == "pending" &&
+        base::TimeTicks::Now() - entry->created > base::Minutes(10)) {
+      entry->info.status = "expired";
+    }
+  }
+}
+
+std::optional<CredentialRequestInfo> TemporaryCredentials::Request(
+    const std::string& context,
+    const std::string& conversation,
+    const std::string& skill,
+    bool replace,
+    bool reuse_only) {
+  ExpirePending();
+  std::erase_if(entries_, [](const auto& item) {
+    return item.second->info.status == "expired" ||
+           item.second->info.status == "cancelled";
+  });
+  if (!contexts_.contains(context) ||
+      !base::Uuid::ParseLowercase(conversation).is_valid() ||
+      !IsSupportedSkill(skill) || (replace && reuse_only)) {
+    return std::nullopt;
+  }
+  if (replace) {
+    std::erase_if(entries_, [&](const auto& item) {
+      return item.second->context == context &&
+             item.second->info.skill_id == skill;
+    });
+  }
+  for (const auto& [id, entry] : entries_) {
+    if (entry->context == context && entry->info.skill_id == skill &&
+        entry->info.status == "ready") {
+      return entry->info;
+    }
+  }
+  // Unattended tasks may reuse secrets, but must never create an input form.
+  if (reuse_only) {
+    return CredentialRequestInfo{{}, conversation, skill, "expired", {}};
+  }
+  for (const auto& [id, entry] : entries_) {
+    if (entry->context == context &&
+        entry->info.conversation_id == conversation &&
+        entry->info.skill_id == skill && entry->info.status == "pending") {
+      return entry->info;
+    }
+  }
+  if (entries_.size() >= 128) {
+    return std::nullopt;
+  }
+  auto entry = std::make_unique<Entry>();
+  entry->context = context;
+  entry->created = base::TimeTicks::Now();
+  entry->info = {base::Uuid::GenerateRandomV4().AsLowercaseString(),
+                 conversation,
+                 skill,
+                 "pending",
+                 {}};
+  auto info = entry->info;
+  entries_[info.request_id] = std::move(entry);
+  return info;
+}
+
+std::optional<CredentialRequestInfo> TemporaryCredentials::Status(
+    const std::string& context,
+    const std::string& request) {
+  ExpirePending();
+  auto found = entries_.find(request);
+  if (found == entries_.end() || found->second->context != context ||
+      !contexts_.contains(context)) {
+    return std::nullopt;
+  }
+  return found->second->info;
+}
+
+std::optional<CredentialRequestInfo> TemporaryCredentials::PendingForOwner(
+    const void* owner,
+    const std::string& conversation) {
+  ExpirePending();
+  for (const auto& [id, entry] : entries_) {
+    const auto context = contexts_.find(entry->context);
+    if (context != contexts_.end() && context->second == owner &&
+        entry->info.conversation_id == conversation &&
+        entry->info.status == "pending") {
+      return entry->info;
+    }
+  }
+  return std::nullopt;
+}
+
+bool TemporaryCredentials::Submit(const void* owner,
+                                  const std::string& request,
+                                  std::string account,
+                                  std::string password) {
+  ExpirePending();
+  auto found = entries_.find(request);
+  const bool valid = found != entries_.end() &&
+                     contexts_.contains(found->second->context) &&
+                     contexts_.at(found->second->context) == owner &&
+                     found->second->info.status == "pending" &&
+                     ValidCredentials(account, password);
+  if (valid) {
+    // Discard other pending forms so a later submission cannot silently
+    // replace the credential already in use by another conversation.
+    const auto& submitted = *found->second;
+    std::erase_if(entries_, [&](const auto& item) {
+      return item.first != request &&
+             item.second->context == submitted.context &&
+             item.second->info.skill_id == submitted.info.skill_id;
+    });
+    found->second->account = account;
+    found->second->password = password;
+    found->second->info.credential_ref =
+        base::Uuid::GenerateRandomV4().AsLowercaseString();
+    found->second->info.status = "ready";
+  }
+  WipeCredentialString(account);
+  WipeCredentialString(password);
+  return valid;
+}
+
+bool TemporaryCredentials::Provide(const void* owner,
+                                   const std::string& skill,
+                                   std::string account,
+                                   std::string password) {
+  bool accepted = false;
+  if (owner && IsSupportedSkill(skill) && ValidCredentials(account, password)) {
+    const auto context = ContextForOwner(owner);
+    ExpirePending();
+    std::string request_id;
+    for (const auto& [id, entry] : entries_) {
+      if (entry->context == context && entry->info.skill_id == skill &&
+          entry->info.status == "pending") {
+        request_id = id;
+        break;
+      }
+    }
+    if (request_id.empty()) {
+      auto request =
+          Request(context, base::Uuid::GenerateRandomV4().AsLowercaseString(),
+                  skill, true);
+      if (request) {
+        request_id = request->request_id;
+      }
+    }
+    if (!request_id.empty()) {
+      accepted =
+          Submit(owner, request_id, std::move(account), std::move(password));
+    }
+  }
+  WipeCredentialString(account);
+  WipeCredentialString(password);
+  return accepted;
+}
+
+bool TemporaryCredentials::Cancel(const std::string& context,
+                                  const std::string& request) {
+  auto found = entries_.find(request);
+  if (found == entries_.end() || found->second->context != context ||
+      found->second->info.status != "pending") {
+    return false;
+  }
+  found->second->info.status = "cancelled";
+  return true;
+}
+
+bool TemporaryCredentials::CancelForOwner(const void* owner,
+                                          const std::string& request) {
+  auto found = entries_.find(request);
+  if (found == entries_.end() || !contexts_.contains(found->second->context) ||
+      contexts_.at(found->second->context) != owner) {
+    return false;
+  }
+  return Cancel(found->second->context, request);
+}
+
+void TemporaryCredentials::ClearConversation(const std::string& context,
+                                             const std::string& conversation) {
+  std::erase_if(entries_, [&](const auto& item) {
+    return item.second->context == context &&
+           item.second->info.conversation_id == conversation &&
+           item.second->info.status != "ready";
+  });
+}
+
+void TemporaryCredentials::ClearOwner(const void* owner) {
+  std::erase_if(entries_, [&](const auto& item) {
+    const auto context = contexts_.find(item.second->context);
+    return context != contexts_.end() && context->second == owner;
+  });
+  std::erase_if(contexts_,
+                [&](const auto& item) { return item.second == owner; });
+}
+
+std::optional<CredentialInput> TemporaryCredentials::PrepareInput(
+    const std::string& context,
+    const std::string& conversation,
+    const std::string& credential_ref,
+    const std::string& skill,
+    const std::string& input_json) {
+  if (!contexts_.contains(context) ||
+      !base::Uuid::ParseLowercase(conversation).is_valid() ||
+      !IsSupportedSkill(skill) || input_json.size() > 8192) {
+    return std::nullopt;
+  }
+  auto input = base::JSONReader::ReadDict(input_json, base::JSON_PARSE_RFC);
+  if (!input) {
+    return std::nullopt;
+  }
+  for (const auto [key, value] : *input) {
+    if (key != "scenario" && key != "cert_no" && key != "unit_name") {
+      return std::nullopt;
+    }
+    if (!value.is_string()) {
+      return std::nullopt;
+    }
+  }
+  const auto* scenario = input->FindString("scenario");
+  if (!scenario || (*scenario != "finance" && *scenario != "finance_single" &&
+                    *scenario != "travel" && *scenario != "travel_single" &&
+                    *scenario != "lastpay" && *scenario != "budget")) {
+    return std::nullopt;
+  }
+  if ((*scenario == "finance_single" || *scenario == "travel_single") &&
+      (!input->FindString("cert_no") ||
+       input->FindString("cert_no")->empty())) {
+    return std::nullopt;
+  }
+  if (*scenario != "finance_single" && *scenario != "travel_single" &&
+      input->contains("cert_no")) {
+    return std::nullopt;
+  }
+  if (*scenario == "budget" && input->contains("unit_name")) {
+    return std::nullopt;
+  }
+  for (const auto& [id, entry] : entries_) {
+    if (entry->context == context && entry->info.skill_id == skill &&
+        entry->info.status == "ready" &&
+        entry->info.credential_ref == credential_ref &&
+        !entry->revoked->load()) {
+      input->Set("account", entry->account);
+      input->Set("password", entry->password);
+      auto json = base::WriteJson(*input);
+      if (!json || json->size() > 32768) {
+        return std::nullopt;
+      }
+      CredentialInput result{std::move(*json), entry->account, entry->password,
+                             entry->revoked};
+      WipeCredentialString(*input->FindString("account"));
+      WipeCredentialString(*input->FindString("password"));
+      return result;
+    }
+  }
+  return std::nullopt;
+}
+
+}  // namespace browseros

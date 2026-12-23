diff --git a/chrome/browser/browseros/python/python_sandbox_win.cc b/chrome/browser/browseros/python/python_sandbox_win.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/python/python_sandbox_win.cc
@@ -0,0 +1,297 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/python/python_sandbox_win.h"
+
+#include <userenv.h>
+
+#include <set>
+#include <utility>
+
+#include "base/files/file_enumerator.h"
+#include "base/files/file_util.h"
+#include "base/no_destructor.h"
+#include "base/strings/stringprintf.h"
+#include "base/strings/utf_string_conversions.h"
+#include "base/synchronization/lock.h"
+#include "base/uuid.h"
+#include "base/win/access_control_list.h"
+#include "base/win/access_token.h"
+#include "base/win/scoped_handle.h"
+#include "base/win/security_descriptor.h"
+#include "base/win/security_util.h"
+
+namespace browseros {
+namespace {
+
+constexpr wchar_t kRuntimeCapability[] = L"GensideAI.PythonRuntime.Read";
+constexpr DWORD kReadExecute = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE;
+constexpr DWORD kSkillAccess =
+    kReadExecute | FILE_GENERIC_WRITE | DELETE | FILE_DELETE_CHILD;
+constexpr DWORD kInherit = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
+constexpr size_t kMaxEntries = 10000;
+
+// Use the same registration APIs as sandbox/win/src/app_container_base.cc.
+// Register an identity without creating/granting default private storage.
+using RegisterSidFunction = HRESULT(WINAPI*)(PSID, LPCWSTR, LPCWSTR);
+using UnregisterSidFunction = HRESULT(WINAPI*)(PSID);
+
+RegisterSidFunction RegisterSidApi() {
+  return reinterpret_cast<RegisterSidFunction>(::GetProcAddress(
+      ::GetModuleHandleW(L"kernelbase.dll"), "AppContainerRegisterSid"));
+}
+
+UnregisterSidFunction UnregisterSidApi() {
+  return reinterpret_cast<UnregisterSidFunction>(::GetProcAddress(
+      ::GetModuleHandleW(L"kernelbase.dll"), "AppContainerUnregisterSid"));
+}
+
+base::Lock& AclLock() {
+  static base::NoDestructor<base::Lock> lock;
+  return *lock;
+}
+
+struct Entry {
+  base::FilePath path;
+  base::win::ScopedHandle handle;
+  bool directory;
+};
+
+// Hold handles without FILE_SHARE_DELETE during preparation so an entry cannot
+// be swapped for a junction between validation and updating its security.
+bool CollectEntries(const base::FilePath& root,
+                    bool writable,
+                    std::vector<Entry>* entries) {
+  std::vector<base::FilePath> pending = {root};
+  auto caller = base::win::AccessToken::FromCurrentProcess();
+  if (!caller) {
+    return false;
+  }
+  while (!pending.empty()) {
+    base::FilePath path = std::move(pending.back());
+    pending.pop_back();
+    if (entries->size() >= kMaxEntries) {
+      ::SetLastError(ERROR_TOO_MANY_OPEN_FILES);
+      return false;
+    }
+    DWORD access = READ_CONTROL | WRITE_DAC;
+    auto open = [&](DWORD desired) {
+      return base::win::ScopedHandle(::CreateFileW(
+          path.value().c_str(), desired, FILE_SHARE_READ | FILE_SHARE_WRITE,
+          nullptr, OPEN_EXISTING,
+          FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
+    };
+    auto handle = open(access);
+    BY_HANDLE_FILE_INFORMATION info = {};
+    if (!handle.is_valid() ||
+        !::GetFileInformationByHandle(handle.get(), &info)) {
+      return false;
+    }
+    if ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
+        (!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) &&
+         info.nNumberOfLinks != 1)) {
+      ::SetLastError(ERROR_ACCESS_DENIED);
+      return false;
+    }
+    if (writable) {
+      auto writable_handle = open(access | WRITE_OWNER);
+      if (writable_handle.is_valid()) {
+        handle = std::move(writable_handle);
+      } else {
+        // An owner can edit its DACL but may inherit only Modify rights. Grant
+        // only the owner the WRITE_OWNER right needed to lower the MIC label.
+        auto sd = base::win::SecurityDescriptor::FromHandle(
+            handle.get(), base::win::SecurityObjectType::kKernel,
+            DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION);
+        if (!sd || !sd->owner() ||
+            !sd->owner()->Equal(caller->User().GetPSID()) ||
+            !sd->SetDaclEntry(caller->User(),
+                              base::win::SecurityAccessMode::kGrant,
+                              WRITE_OWNER, 0) ||
+            !sd->WriteToHandle(handle.get(),
+                               base::win::SecurityObjectType::kKernel,
+                               DACL_SECURITY_INFORMATION)) {
+          return false;
+        }
+        handle = open(access | WRITE_OWNER);
+      }
+    }
+    if (!handle.is_valid() ||
+        !::GetFileInformationByHandle(handle.get(), &info)) {
+      return false;
+    }
+    bool directory = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY;
+    entries->push_back({path, std::move(handle), directory});
+    if (directory) {
+      base::FileEnumerator children(
+          path, false,
+          base::FileEnumerator::FILES | base::FileEnumerator::DIRECTORIES, {},
+          base::FileEnumerator::FolderSearchPolicy::ALL,
+          base::FileEnumerator::ErrorPolicy::STOP_ENUMERATION);
+      for (auto child = children.Next(); !child.empty();
+           child = children.Next()) {
+        pending.push_back(std::move(child));
+      }
+      if (children.GetError() != base::File::FILE_OK) {
+        return false;
+      }
+    }
+  }
+  return true;
+}
+
+bool GrantEntries(std::vector<Entry>& entries,
+                  const base::win::Sid& sid,
+                  bool writable) {
+  for (auto& entry : entries) {
+    auto sd = base::win::SecurityDescriptor::FromHandle(
+        entry.handle.get(), base::win::SecurityObjectType::kKernel,
+        DACL_SECURITY_INFORMATION);
+    if (!sd ||
+        !sd->SetDaclEntry(sid, base::win::SecurityAccessMode::kGrant,
+                          writable ? kSkillAccess : kReadExecute,
+                          entry.directory ? kInherit : 0) ||
+        !sd->WriteToHandle(entry.handle.get(),
+                           base::win::SecurityObjectType::kKernel,
+                           DACL_SECURITY_INFORMATION)) {
+      return false;
+    }
+    if (writable) {
+      base::win::SecurityDescriptor label;
+      if (!label.SetMandatoryLabel(SECURITY_MANDATORY_LOW_RID,
+                                   entry.directory ? kInherit : 0,
+                                   SYSTEM_MANDATORY_LABEL_NO_WRITE_UP) ||
+          !label.WriteToHandle(entry.handle.get(),
+                               base::win::SecurityObjectType::kKernel,
+                               LABEL_SECURITY_INFORMATION)) {
+        return false;
+      }
+    }
+  }
+  return true;
+}
+
+void RevokeSkillAccess(const base::FilePath& root, const base::win::Sid& sid) {
+  std::vector<base::FilePath> pending = {root};
+  size_t count = 0;
+  while (!pending.empty() && count++ < kMaxEntries) {
+    auto path = std::move(pending.back());
+    pending.pop_back();
+    base::win::ScopedHandle handle(::CreateFileW(
+        path.value().c_str(), READ_CONTROL | WRITE_DAC,
+        FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
+        FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr));
+    BY_HANDLE_FILE_INFORMATION info = {};
+    if (!handle.is_valid() ||
+        !::GetFileInformationByHandle(handle.get(), &info) ||
+        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) {
+      continue;
+    }
+    auto sd = base::win::SecurityDescriptor::FromHandle(
+        handle.get(), base::win::SecurityObjectType::kKernel,
+        DACL_SECURITY_INFORMATION);
+    if (sd &&
+        sd->SetDaclEntry(sid, base::win::SecurityAccessMode::kRevoke, 0, 0)) {
+      sd->WriteToHandle(handle.get(), base::win::SecurityObjectType::kKernel,
+                        DACL_SECURITY_INFORMATION);
+    }
+    if (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
+      base::FileEnumerator children(
+          path, false,
+          base::FileEnumerator::FILES | base::FileEnumerator::DIRECTORIES);
+      for (auto child = children.Next(); !child.empty();
+           child = children.Next()) {
+        pending.push_back(std::move(child));
+      }
+    }
+  }
+}
+
+}  // namespace
+
+PythonSandbox::PythonSandbox() = default;
+
+PythonSandbox::~PythonSandbox() {
+  if (package_sid_ && !skill_directory_.empty()) {
+    base::AutoLock lock(AclLock());
+    RevokeSkillAccess(skill_directory_, *package_sid_);
+  }
+  if (registered_ && package_sid_) {
+    UnregisterSidApi()(package_sid_->GetPSID());
+  }
+}
+
+bool PythonSandbox::Initialize(const base::FilePath& skill_directory,
+                               const base::FilePath& runtime_directory,
+                               std::string* error) {
+  profile_name_ =
+      L"GensideAI.Python." +
+      base::UTF8ToWide(base::Uuid::GenerateRandomV4().AsLowercaseString());
+  PSID package = nullptr;
+  HRESULT hr = ::DeriveAppContainerSidFromAppContainerName(
+      profile_name_.c_str(), &package);
+  if (FAILED(hr)) {
+    *error =
+        base::StringPrintf("Could not create Python AppContainer (0x%lx)", hr);
+    return false;
+  }
+  package_sid_ = base::win::Sid::FromPSID(package);
+  ::FreeSid(package);
+  if (!package_sid_) {
+    return false;
+  }
+  const auto register_sid = RegisterSidApi();
+  if (!register_sid || !UnregisterSidApi() ||
+      FAILED(register_sid(package_sid_->GetPSID(), profile_name_.c_str(),
+                          L"\u667a\u6167\u5c0f\u8d22\u795e Python"))) {
+    *error = "Could not register Python AppContainer identity";
+    return false;
+  }
+  registered_ = true;
+
+  auto runtime_sid = base::win::Sid::FromNamedCapability(kRuntimeCapability);
+  {
+    base::AutoLock lock(AclLock());
+    static base::NoDestructor<std::set<base::FilePath>> prepared_runtimes;
+    if (!prepared_runtimes->contains(runtime_directory)) {
+      std::vector<base::win::Sid> runtime_sids;
+      runtime_sids.push_back(runtime_sid.Clone());
+      if (!base::win::HasAccessToPath(runtime_directory, runtime_sids,
+                                      kReadExecute, kInherit)) {
+        std::vector<Entry> runtime_entries;
+        if (!CollectEntries(runtime_directory, false, &runtime_entries) ||
+            !GrantEntries(runtime_entries, runtime_sid, false)) {
+          *error = "Could not grant read-only access to bundled Python";
+          return false;
+        }
+      }
+      prepared_runtimes->insert(runtime_directory);
+    }
+    std::vector<Entry> skill_entries;
+    if (!CollectEntries(skill_directory, true, &skill_entries)) {
+      *error = "Skill directory contains links or cannot be safely opened";
+      return false;
+    }
+    skill_directory_ = skill_directory;
+    if (!GrantEntries(skill_entries, *package_sid_, true)) {
+      *error = "Could not configure skill directory access";
+      return false;
+    }
+  }
+  capabilities_.push_back(std::move(runtime_sid));
+  capabilities_.push_back(base::win::Sid::FromNamedCapability(L"registryRead"));
+  capabilities_.push_back(base::win::Sid::FromKnownCapability(
+      base::win::WellKnownCapability::kInternetClient));
+  capabilities_.push_back(base::win::Sid::FromKnownCapability(
+      base::win::WellKnownCapability::kPrivateNetworkClientServer));
+  for (auto& sid : capabilities_) {
+    capability_attributes_.push_back({sid.GetPSID(), SE_GROUP_ENABLED});
+  }
+  security_capabilities_.AppContainerSid = package_sid_->GetPSID();
+  security_capabilities_.Capabilities = capability_attributes_.data();
+  security_capabilities_.CapabilityCount = capability_attributes_.size();
+  return true;
+}
+
+}  // namespace browseros

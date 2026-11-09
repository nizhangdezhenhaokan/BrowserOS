diff --git a/chrome/browser/ui/webui/help/winsparkle_version_updater_win.cc b/chrome/browser/ui/webui/help/winsparkle_version_updater_win.cc
new file mode 100644
index 0000000000000000000000000000000000000000..10d4672c324495e8a2b11fce19cfcd6bb542876f
--- /dev/null
+++ b/chrome/browser/ui/webui/help/winsparkle_version_updater_win.cc
@@ -0,0 +1,73 @@
+// Copyright 2024 BrowserOS Authors. All rights reserved.
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/ui/webui/help/winsparkle_version_updater_win.h"
+
+#include <string>
+
+#include "base/functional/bind.h"
+#include "base/task/task_traits.h"
+#include "base/task/thread_pool.h"
+#include "chrome/browser/first_run/upgrade_util.h"
+
+WinSparkleVersionUpdater::WinSparkleVersionUpdater() {
+  winsparkle_glue::AddObserver(this);
+}
+
+WinSparkleVersionUpdater::~WinSparkleVersionUpdater() {
+  winsparkle_glue::RemoveObserver(this);
+}
+
+void WinSparkleVersionUpdater::CheckForUpdate(StatusCallback status_callback,
+                                              PromoteCallback) {
+  status_callback_ = std::move(status_callback);
+  RunCallback(CHECKING);
+
+  // A background update may already be installed and only waiting for a
+  // relaunch — same short-circuit as the Google Update implementation.
+  base::ThreadPool::PostTaskAndReplyWithResult(
+      FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_VISIBLE},
+      base::BindOnce(&upgrade_util::IsUpdatePendingRestart),
+      base::BindOnce(&WinSparkleVersionUpdater::OnPendingRestartCheck,
+                     weak_factory_.GetWeakPtr()));
+}
+
+void WinSparkleVersionUpdater::OnPendingRestartCheck(
+    bool is_update_pending_restart) {
+  if (is_update_pending_restart) {
+    RunCallback(NEARLY_UPDATED);
+    return;
+  }
+  winsparkle_glue::CheckForUpdatesWithUI();
+}
+
+void WinSparkleVersionUpdater::OnUpdateFound() {
+  // WinSparkle's dialog is downloading / awaiting user choice; the install
+  // completion arrives via OnUpdateInstalled.
+  RunCallback(UPDATING, u"发现新版本，请在更新窗口中下载并安装。");
+}
+
+void WinSparkleVersionUpdater::OnNoUpdateFound() {
+  RunCallback(UPDATED);
+}
+
+void WinSparkleVersionUpdater::OnUpdateCancelled() {
+  RunCallback(UPDATED, u"发现新版本，本次更新已取消，可重新检查并安装。");
+}
+
+void WinSparkleVersionUpdater::OnUpdateInstalled() {
+  RunCallback(NEARLY_UPDATED);
+}
+
+void WinSparkleVersionUpdater::OnUpdateError() {
+  RunCallback(FAILED, u"更新失败，请检查更新服务器连接后重试。");
+}
+
+void WinSparkleVersionUpdater::RunCallback(Status status,
+                                         const std::u16string& message) {
+  if (status_callback_.is_null()) {
+    return;
+  }
+  status_callback_.Run(status, 0, false, false, std::string(), 0, message);
+}

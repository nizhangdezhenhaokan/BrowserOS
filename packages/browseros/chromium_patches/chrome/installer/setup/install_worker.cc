diff --git a/chrome/installer/setup/install_worker.cc b/chrome/installer/setup/install_worker.cc
--- a/chrome/installer/setup/install_worker.cc
+++ b/chrome/installer/setup/install_worker.cc
@@ -305,5 +305,20 @@
       WorkItem::MoveTreeOptions{.check_for_duplicates = check_for_duplicates,
                                 .lenient_deletion = true});

+  // GensideAI ships Python beside the executable, outside the version dir.
+  // Other products do not put this optional resource into their archive.
+  const base::FilePath python_runtime = src_path.AppendASCII("python_runtime");
+  if (base::DirectoryExists(python_runtime)) {
+    install_list->AddMoveTreeWorkItem(
+        python_runtime, target_path.AppendASCII("python_runtime"), temp_path,
+        WorkItem::MoveTreeOptions{.check_for_duplicates = true,
+                                  .lenient_deletion = true});
+    // Provide the product-named entry point while keeping chrome.exe for
+    // Chromium's existing launch and process behavior.
+    install_list->AddCopyTreeWorkItem(
+        src_path.Append(installer::kChromeExe),
+        target_path.AppendASCII("GensideAI.exe"), temp_path);
+  }
+
   // Copy installer in install directory.
   AddInstallerCopyTasks(install_params, install_list);

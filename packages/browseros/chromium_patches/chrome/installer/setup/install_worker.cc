diff --git a/chrome/installer/setup/install_worker.cc b/chrome/installer/setup/install_worker.cc
index 59679ed..02eef26 100644
--- a/chrome/installer/setup/install_worker.cc
+++ b/chrome/installer/setup/install_worker.cc
@@ -306,4 +306,34 @@ void AddChromeWorkItems(const InstallParams& install_params,
                                 .lenient_deletion = true});

+  // GensideAI ships Python beside the executable, outside the version dir.
+  // Other products do not put this optional resource into their archive.
+  const base::FilePath python_runtime = src_path.AppendASCII("python_runtime");
+  if (base::DirectoryExists(python_runtime)) {
+    install_list->AddMoveTreeWorkItem(
+        python_runtime, target_path.AppendASCII("python_runtime"), temp_path,
+        WorkItem::MoveTreeOptions{.check_for_duplicates = true,
+                                  .lenient_deletion = true});
+    // Grant only the Python runtime capability read/execute access. This is
+    // needed for system installs where the browser cannot modify these ACLs.
+    WorkItem* python_acl = install_list->AddCallbackWorkItem(
+        base::BindOnce(
+            [](const base::FilePath& runtime, const CallbackWorkItem&) {
+              std::vector<base::win::Sid> sids;
+              sids.push_back(base::win::Sid::FromNamedCapability(
+                  L"GensideAI.PythonRuntime.Read"));
+              return base::win::GrantAccessToPath(
+                  runtime, sids, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE,
+                  OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE);
+            },
+            target_path.AppendASCII("python_runtime")),
+        base::DoNothing());
+    python_acl->set_rollback_enabled(false);
+    // Provide the product-named entry point while keeping chrome.exe for
+    // Chromium's existing launch and process behavior.
+    install_list->AddCopyTreeWorkItem(
+        src_path.Append(installer::kChromeExe),
+        target_path.Append(L"智慧小财神.exe"), temp_path);
+    // Retire the old entry point when upgrading an existing installation.
+    install_list
+        ->AddDeleteTreeWorkItem(target_path.AppendASCII("GensideAI.exe"),
+                                temp_path)
+        ->set_best_effort(true);
+  }
+
   // Copy installer in install directory.
   AddInstallerCopyTasks(install_params, install_list);

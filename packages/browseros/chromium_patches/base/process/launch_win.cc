diff --git a/base/process/launch_win.cc b/base/process/launch_win.cc
--- a/base/process/launch_win.cc
+++ b/base/process/launch_win.cc
@@ -257,6 +257,12 @@

 Process LaunchProcess(const CommandLine& cmdline,
                       const LaunchOptions& options) {
+  if ((options.app_container_capabilities ||
+       options.low_privilege_app_container) &&
+      (options.elevated || options.as_user)) {
+    ::SetLastError(ERROR_INVALID_PARAMETER);
+    return Process();
+  }
   if (options.elevated) {
     return LaunchElevatedProcess(cmdline, options.start_hidden, options.wait);
   }
@@ -265,6 +271,12 @@

 Process LaunchProcess(const CommandLine::StringType& cmdline,
                       const LaunchOptions& options) {
+  if ((options.app_container_capabilities ||
+       options.low_privilege_app_container) &&
+      (options.elevated || options.as_user)) {
+    ::SetLastError(ERROR_INVALID_PARAMETER);
+    return Process();
+  }
   // Retain the command line on the stack for investigating shutdown hangs
   // tracked in https://crbug.com/1431378
   DEBUG_ALIAS_FOR_WCHARCSTR(cmdline_for_debugging, cmdline.c_str(), 200);
@@ -283,9 +295,25 @@
   win::StartupInformation startup_info_wrapper;
   STARTUPINFO* startup_info = startup_info_wrapper.startup_info();
   DWORD flags = 0;
+  DWORD app_package_policy = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
+  HANDLE creation_job = options.job_handle;
+  if (options.low_privilege_app_container &&
+      !options.app_container_capabilities) {
+    ::SetLastError(ERROR_INVALID_PARAMETER);
+    return Process();
+  }

   // Count extended attributes before reserving space.
   DWORD attribute_count = 0;
+  if (options.app_container_capabilities) {
+    ++attribute_count;
+    if (options.low_privilege_app_container) {
+      ++attribute_count;
+    }
+    if (creation_job) {
+      ++attribute_count;
+    }
+  }
   // Count PROC_THREAD_ATTRIBUTE_MITIGATION_POLICY.
   if (options.disable_cetcompat &&
       base::win::GetVersion() >= base::win::Version::WIN10_20H1) {
@@ -305,6 +333,23 @@
       return Process();
     }
     flags |= EXTENDED_STARTUPINFO_PRESENT;
+  }
+
+  if (options.app_container_capabilities) {
+    flags |= CREATE_NO_WINDOW;
+    if (!startup_info_wrapper.UpdateProcThreadAttribute(
+            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
+            options.app_container_capabilities.get(),
+            sizeof(SECURITY_CAPABILITIES)) ||
+        (options.low_privilege_app_container &&
+         !startup_info_wrapper.UpdateProcThreadAttribute(
+             PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
+             &app_package_policy, sizeof(app_package_policy))) ||
+        (creation_job && !startup_info_wrapper.UpdateProcThreadAttribute(
+                             PROC_THREAD_ATTRIBUTE_JOB_LIST, &creation_job,
+                             sizeof(creation_job)))) {
+      return Process();
+    }
   }

   // Set PROC_THREAD_ATTRIBUTE_MITIGATION_POLICY.
@@ -437,7 +482,7 @@
   }
   win::ScopedProcessInformation process_info(temp_process_info);

-  if (options.job_handle &&
+  if (options.job_handle && !options.app_container_capabilities &&
       !AssignProcessToJobObject(options.job_handle,
                                 process_info.process_handle())) {
     DPLOG(ERROR) << "Could not AssignProcessToObject";

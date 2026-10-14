diff --git a/chrome/app/chrome_exe_main_win.cc b/chrome/app/chrome_exe_main_win.cc
index 8aae455d25..7b0999840d 100644
--- a/chrome/app/chrome_exe_main_win.cc
+++ b/chrome/app/chrome_exe_main_win.cc
@@ -329,22 +329,28 @@ int main() {
   // Signal Chrome Elf that Chrome has begun to start.
   SignalChromeElf();
 
-  // The exit manager is in charge of calling the dtors of singletons.
-  base::AtExitManager exit_manager;
-
-  if (AttemptFastNotify(*command_line))
-    return 0;
-
-  // Load and launch the chrome dll. *Everything* happens inside.
-  VLOG(1) << "About to load main DLL.";
-  MainDllLoader* loader = MakeMainDllLoader();
-  int rc = loader->Launch(instance, exe_entry_point_ticks);
-  loader->RelaunchChromeBrowserWithNewCommandLineIfNeeded();
-  delete loader;
-
-  // Process shutdown is hard and some process types have been crashing during
-  // shutdown. TerminateCurrentProcessImmediately is safer and faster.
-  if (process_type == switches::kUtilityProcess) {
+  int rc = 0;
+  {
+    // The exit manager is in charge of calling the dtors of singletons.
+    base::AtExitManager exit_manager;
+
+    if (!AttemptFastNotify(*command_line)) {
+      // Load and launch the chrome dll. *Everything* happens inside.
+      VLOG(1) << "About to load main DLL.";
+      MainDllLoader* loader = MakeMainDllLoader();
+      rc = loader->Launch(instance, exe_entry_point_ticks);
+      loader->RelaunchChromeBrowserWithNewCommandLineIfNeeded();
+      delete loader;
+    }
+
+    // Process shutdown is hard and some process types have been crashing during
+    // shutdown. TerminateCurrentProcessImmediately is safer and faster.
+    if (process_type == switches::kUtilityProcess) {
+      base::Process::TerminateCurrentProcessImmediately(rc);
+    }
+  }
+
+  if (process_type.empty() && ::GetModuleHandleW(L"edpking64.dll")) {
     base::Process::TerminateCurrentProcessImmediately(rc);
   }
   return rc;

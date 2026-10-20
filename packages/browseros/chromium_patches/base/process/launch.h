diff --git a/base/process/launch.h b/base/process/launch.h
--- a/base/process/launch.h
+++ b/base/process/launch.h
@@ -30,6 +30,7 @@

 #if BUILDFLAG(IS_WIN)
 #include "base/win/windows_types.h"
+struct _SECURITY_CAPABILITIES;
 #elif BUILDFLAG(IS_FUCHSIA)
 #include <lib/fdio/spawn.h>
 #include <zircon/types.h>
@@ -187,6 +188,12 @@
   // the job object fails.
   HANDLE job_handle = nullptr;

+  // Optional AppContainer attributes. The structure and its SID storage must
+  // remain alive until LaunchProcess returns. No fallback to an ordinary token
+  // occurs if the OS rejects these attributes.
+  raw_ptr<_SECURITY_CAPABILITIES> app_container_capabilities = nullptr;
+  bool low_privilege_app_container = false;
+
   // Handles for the redirection of stdin, stdout and stderr. The caller should
   // either set all three of them or none (i.e. there is no way to redirect
   // stderr without redirecting stdin).

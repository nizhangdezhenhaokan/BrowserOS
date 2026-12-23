diff --git a/chrome/browser/guest_view/recorder_password_client.h b/chrome/browser/guest_view/recorder_password_client.h
new file mode 100644
--- /dev/null
+++ b/chrome/browser/guest_view/recorder_password_client.h
@@ -0,0 +1,16 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_GUEST_VIEW_RECORDER_PASSWORD_CLIENT_H_
+#define CHROME_BROWSER_GUEST_VIEW_RECORDER_PASSWORD_CLIENT_H_
+
+namespace content {
+class WebContents;
+}
+
+namespace browseros {
+void MaybeAttachRecorderPasswordClient(content::WebContents* contents);
+}
+
+#endif  // CHROME_BROWSER_GUEST_VIEW_RECORDER_PASSWORD_CLIENT_H_

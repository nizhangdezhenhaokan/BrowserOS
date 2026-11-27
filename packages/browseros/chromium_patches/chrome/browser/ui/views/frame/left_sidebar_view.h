diff --git a/chrome/browser/ui/views/frame/left_sidebar_view.h b/chrome/browser/ui/views/frame/left_sidebar_view.h
new file mode 100644
index 0000000000000000000000000000000000000000..fbef8485fbfeb4d6f21b9bf8514faf10083df5e1
--- /dev/null
+++ b/chrome/browser/ui/views/frame/left_sidebar_view.h
@@ -0,0 +1,63 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_UI_VIEWS_FRAME_LEFT_SIDEBAR_VIEW_H_
+#define CHROME_BROWSER_UI_VIEWS_FRAME_LEFT_SIDEBAR_VIEW_H_
+
+#include <array>
+#include <cstddef>
+
+#include "base/memory/raw_ptr.h"
+#include "base/memory/raw_ref.h"
+#include "chrome/browser/ui/tabs/tab_strip_model_observer.h"
+#include "content/public/browser/web_contents_observer.h"
+#include "ui/views/view.h"
+
+class Browser;
+
+namespace content {
+class NavigationHandle;
+}
+
+namespace views {
+class ImageButton;
+}
+
+// A window-level launcher whose selection follows the active tab's committed
+// main-frame URL. The layout manager controls visibility independently.
+class LeftSidebarView : public views::View,
+                        private TabStripModelObserver,
+                        private content::WebContentsObserver {
+  METADATA_HEADER(LeftSidebarView, views::View)
+
+ public:
+  static constexpr int kWidth = 56;
+
+  explicit LeftSidebarView(Browser& browser);
+  ~LeftSidebarView() override;
+
+  bool expanded() const { return expanded_; }
+  void Toggle();
+
+ private:
+  static constexpr size_t kItemCount = 7;
+
+  void OpenItem(size_t index);
+  void UpdateSelection();
+
+  // TabStripModelObserver:
+  void OnTabStripModelChanged(
+      TabStripModel* tab_strip_model,
+      const TabStripModelChange& change,
+      const TabStripSelectionChange& selection) override;
+
+  // content::WebContentsObserver:
+  void DidFinishNavigation(content::NavigationHandle* navigation) override;
+
+  const raw_ref<Browser> browser_;
+  std::array<raw_ptr<views::ImageButton>, kItemCount> buttons_;
+  bool expanded_ = false;
+};
+
+#endif  // CHROME_BROWSER_UI_VIEWS_FRAME_LEFT_SIDEBAR_VIEW_H_

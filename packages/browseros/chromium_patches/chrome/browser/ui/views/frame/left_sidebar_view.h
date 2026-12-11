diff --git a/chrome/browser/ui/views/frame/left_sidebar_view.h b/chrome/browser/ui/views/frame/left_sidebar_view.h
new file mode 100644
index 0000000000000000000000000000000000000000..d961a7989c12a23e65b5f7effa629fc912fc2611
--- /dev/null
+++ b/chrome/browser/ui/views/frame/left_sidebar_view.h
@@ -0,0 +1,80 @@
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
+#include "ui/gfx/animation/slide_animation.h"
+#include "ui/views/animation/animation_delegate_views.h"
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
+                        private content::WebContentsObserver,
+                        private views::AnimationDelegateViews {
+  METADATA_HEADER(LeftSidebarView, views::View)
+
+ public:
+  static constexpr int kWidth = 46;
+
+  explicit LeftSidebarView(Browser& browser);
+  ~LeftSidebarView() override;
+
+  bool expanded() const { return expanded_; }
+  void Toggle();
+  int GetVisibleWidth() const;
+  bool IsAnimating() const { return slide_animation_.is_animating(); }
+
+  gfx::AnimationContainer* animation_container_for_testing() {
+    return container();
+  }
+
+ private:
+  static constexpr size_t kItemCount = 7;
+
+  void OpenItem(size_t index);
+  void UpdateSelection();
+
+  // views::View:
+  void Layout(PassKey) override;
+
+  // views::AnimationDelegateViews:
+  void AnimationProgressed(const gfx::Animation* animation) override;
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
+  raw_ptr<views::View> items_container_ = nullptr;
+  std::array<raw_ptr<views::ImageButton>, kItemCount> buttons_;
+  bool expanded_ = true;
+  gfx::SlideAnimation slide_animation_{this};
+};
+
+#endif  // CHROME_BROWSER_UI_VIEWS_FRAME_LEFT_SIDEBAR_VIEW_H_

diff --git a/chrome/browser/ui/views/frame/browser_view_browsertest.cc b/chrome/browser/ui/views/frame/browser_view_browsertest.cc
index 219024e16b48fa7dc4e0036b98ab0757d5245fcd..1956a7cd51c7f12d9d444e511ef59c7d3751c7bd 100644
--- a/chrome/browser/ui/views/frame/browser_view_browsertest.cc
+++ b/chrome/browser/ui/views/frame/browser_view_browsertest.cc
@@ -6,12 +6,14 @@
 
 #include <memory>
 #include <optional>
+#include <string_view>
 
 #include "base/callback_list.h"
 #include "base/feature_list.h"
 #include "base/functional/bind.h"
 #include "base/memory/raw_ptr.h"
 #include "base/strings/utf_string_conversions.h"
+#include "base/test/scoped_feature_list.h"
 #include "base/test/values_test_util.h"
 #include "base/time/time.h"
 #include "build/build_config.h"
@@ -31,17 +33,20 @@
 #include "chrome/browser/ui/navigator/browser_navigator.h"
 #include "chrome/browser/ui/tab_modal_confirm_dialog.h"
 #include "chrome/browser/ui/tab_ui_helper.h"
+#include "chrome/browser/ui/layout_constants.h"
 #include "chrome/browser/ui/tabs/public/tab_features.h"
 #include "chrome/browser/ui/tabs/split_tab_metrics.h"
 #include "chrome/browser/ui/tabs/tab_strip_model.h"
 #include "chrome/browser/ui/tabs/tab_strip_user_gesture_details.h"
 #include "chrome/browser/ui/test/test_browser_ui.h"
 #include "chrome/browser/ui/ui_features.h"
+#include "chrome/browser/ui/view_ids.h"
 #include "chrome/browser/ui/views/bookmarks/bookmark_bar_view.h"
 #include "chrome/browser/ui/views/bookmarks/bookmark_bar_view_observer.h"
 #include "chrome/browser/ui/views/frame/browser_view.h"
 #include "chrome/browser/ui/views/frame/contents_container_view.h"
 #include "chrome/browser/ui/views/frame/immersive_mode_tester.h"
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
 #include "chrome/browser/ui/views/frame/multi_contents_view.h"
 #include "chrome/browser/ui/views/frame/multi_contents_view_drop_target_controller.h"
 #include "chrome/browser/ui/views/frame/scrim_view.h"
@@ -50,7 +55,11 @@
 #include "chrome/browser/ui/views/side_panel/side_panel_coordinator.h"
 #include "chrome/browser/ui/views/tabs/tab/tab_accessibility.h"
 #include "chrome/browser/ui/views/tabs/tab_strip.h"
+#include "chrome/browser/ui/views/toolbar/toolbar_button.h"
+#include "chrome/browser/ui/views/toolbar/toolbar_view.h"
+#include "chrome/browser/ui/views/toolbar/webui_toolbar_web_view.h"
 #include "chrome/browser/ui/window_metadata/window_metadata_controller.h"
+#include "chrome/common/chrome_features.h"
 #include "chrome/common/pref_names.h"
 #include "chrome/common/url_constants.h"
 #include "chrome/grit/branded_strings.h"
@@ -74,16 +83,19 @@
 #include "content/public/browser/invalidate_type.h"
 #include "content/public/browser/web_contents.h"
 #include "content/public/browser/web_contents_observer.h"
+#include "content/public/common/content_features.h"
 #include "content/public/common/drop_data.h"
 #include "content/public/test/browser_test.h"
 #include "content/public/test/browser_test_utils.h"
 #include "content/public/test/scoped_accessibility_mode_override.h"
 #include "content/public/test/scoped_pip_exclusion_override.h"
 #include "content/public/test/test_navigation_observer.h"
+#include "content/public/test/url_loader_interceptor.h"
 #include "media/base/media_switches.h"
 #include "media/capture/capture_switches.h"
 #include "net/traffic_annotation/network_traffic_annotation_test_helper.h"
 #include "testing/gmock/include/gmock/gmock.h"
+#include "ui/accessibility/ax_node_data.h"
 #include "ui/accessibility/platform/ax_platform_node.h"
 #include "ui/accessibility/platform/ax_platform_node_test_helper.h"
 #include "ui/base/buildflags.h"
@@ -91,6 +103,9 @@
 #include "ui/base/ozone_buildflags.h"
 #include "ui/base/ui_base_features.h"
 #include "ui/gfx/geometry/point.h"
+#include "ui/views/accessibility/view_accessibility.h"
+#include "ui/views/controls/button/image_button.h"
+#include "ui/views/test/button_test_api.h"
 #include "ui/views/test/views_test_utils.h"
 #include "url/url_constants.h"
 
@@ -387,6 +402,166 @@ class TestTabModalConfirmDialogDelegate : public TabModalConfirmDialogDelegate {
 };
 }  // namespace
 
+namespace {
+
+class LeftSidebarBrowserTest : public BrowserViewTest,
+                               public testing::WithParamInterface<bool> {
+ public:
+  LeftSidebarBrowserTest() {
+    if (GetParam()) {
+      features_.InitWithFeatures(
+          {features::kInitialWebUI, features::kWebUIBackForwardButton},
+          {features::kWebUIToolbarProcessOverheadExperiment});
+    } else {
+      features_.InitAndDisableFeature(features::kWebUIBackForwardButton);
+    }
+  }
+
+ private:
+  base::test::ScopedFeatureList features_;
+};
+
+INSTANTIATE_TEST_SUITE_P(All, LeftSidebarBrowserTest, testing::Bool());
+
+IN_PROC_BROWSER_TEST_P(LeftSidebarBrowserTest, ToggleAndWindowIsolation) {
+  auto* sidebar = browser_view()->left_sidebar();
+  auto* toolbar = browser_view()->toolbar();
+  auto* toggle = toolbar->left_sidebar_toggle_for_testing();
+  ASSERT_TRUE(sidebar);
+  ASSERT_TRUE(toggle);
+  EXPECT_EQ(GetParam(), features::IsWebUIBackForwardButtonEnabled());
+  views::View* navigation = toolbar->GetViewByID(VIEW_ID_BACK_BUTTON);
+  if (GetParam()) {
+    navigation = toolbar->GetWebUIToolbarViewForTesting();
+  }
+  ASSERT_TRUE(navigation);
+  EXPECT_FALSE(sidebar->GetVisible());
+  EXPECT_EQ(toggle->GetTooltipText(), u"展开左侧功能面板");
+
+  const auto toggle_size = toggle->GetPreferredSize({});
+  const int previous_width = browser_view()->contents_container()->width();
+  const int minimum_width = browser_view()->GetMinimumSize().width();
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  views::test::RunScheduledLayout(browser_view());
+  ASSERT_TRUE(sidebar->GetVisible());
+  EXPECT_EQ(sidebar->width(), LeftSidebarView::kWidth);
+  const int gap = GetLayoutConstant(LayoutConstant::kSidePanelInset);
+  EXPECT_EQ(
+      browser_view()->contents_container()->x() - sidebar->bounds().right(),
+      gap);
+  EXPECT_EQ(browser_view()->contents_container()->width(),
+            previous_width - LeftSidebarView::kWidth - gap);
+  EXPECT_EQ(toggle_size, toggle->GetPreferredSize({}));
+  EXPECT_EQ(browser_view()->GetMinimumSize().width(),
+            minimum_width + LeftSidebarView::kWidth + gap);
+  EXPECT_EQ(toggle->GetTooltipText(), u"收起左侧功能面板");
+  EXPECT_LE(toggle->bounds().right(), navigation->x());
+
+#if BUILDFLAG(IS_WIN)
+  ui_test_utils::ToggleFullscreenModeAndWait(browser());
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_FALSE(sidebar->GetVisible());
+  EXPECT_TRUE(sidebar->expanded());
+  ui_test_utils::ToggleFullscreenModeAndWait(browser());
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_TRUE(sidebar->GetVisible());
+#endif
+
+  auto* second_view = BrowserView::GetBrowserViewForBrowser(
+      CreateBrowser(browser()->profile()));
+  ASSERT_TRUE(second_view->left_sidebar());
+  EXPECT_FALSE(second_view->left_sidebar()->expanded());
+  auto* incognito_view =
+      BrowserView::GetBrowserViewForBrowser(CreateIncognitoBrowser());
+  EXPECT_FALSE(incognito_view->left_sidebar());
+  EXPECT_FALSE(incognito_view->toolbar()->left_sidebar_toggle_for_testing());
+  EXPECT_TRUE(sidebar->expanded());
+
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_FALSE(sidebar->GetVisible());
+  EXPECT_EQ(browser_view()->contents_container()->width(), previous_width);
+}
+
+views::ImageButton* FindSidebarButton(views::View* root,
+                                      std::u16string_view tooltip) {
+  for (views::View* child : root->children()) {
+    if (child->GetTooltipText() == tooltip) {
+      return views::AsViewClass<views::ImageButton>(child);
+    }
+    if (auto* match = FindSidebarButton(child, tooltip)) {
+      return match;
+    }
+  }
+  return nullptr;
+}
+
+bool IsSidebarButtonSelected(views::ImageButton& button) {
+  ui::AXNodeData data;
+  button.GetViewAccessibility().GetAccessibleNodeData(&data);
+  return data.GetBoolAttribute(ax::mojom::BoolAttribute::kSelected);
+}
+
+IN_PROC_BROWSER_TEST_F(BrowserViewTest, LeftSidebarNavigation) {
+  auto* sidebar = browser_view()->left_sidebar();
+  ASSERT_TRUE(sidebar);
+  auto* toggle = browser_view()->toolbar()->left_sidebar_toggle_for_testing();
+  ASSERT_TRUE(toggle);
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  views::test::RunScheduledLayout(browser_view());
+  for (const auto* name : {u"智慧小财神", u"智慧共享财务平台", u"数字化工作台",
+                           u"技能中心", u"浏览器自动化中心", u"定时任务中心"}) {
+    SCOPED_TRACE(base::UTF16ToUTF8(name));
+    auto* button = FindSidebarButton(sidebar, name);
+    ASSERT_TRUE(button);
+    EXPECT_FALSE(button->GetVisibleBounds().IsEmpty());
+    EXPECT_FALSE(button->GetImage(views::Button::STATE_NORMAL).isNull());
+  }
+  auto* workspace = FindSidebarButton(sidebar, u"数字化工作台");
+  auto* settings = FindSidebarButton(sidebar, u"设置");
+  ASSERT_TRUE(workspace);
+  ASSERT_TRUE(settings);
+
+  const GURL target("http://25.75.3.185/");
+  content::URLLoaderInterceptor interceptor(base::BindRepeating(
+      [](const GURL& target,
+         content::URLLoaderInterceptor::RequestParams* params) {
+        if (params->url_request.url != target) {
+          return false;
+        }
+        content::URLLoaderInterceptor::WriteResponse(
+            "HTTP/1.1 200 OK\nContent-Type: text/html\n\n",
+            "<title>Workspace</title>", params->client.get());
+        return true;
+      },
+      target));
+  auto* tabs = browser()->tab_strip_model();
+  const int original_count = tabs->count();
+  auto* original_tab = active_web_contents();
+  content::TestNavigationObserver committed(target);
+  committed.StartWatchingNewWebContents();
+  views::test::ButtonTestApi(workspace).NotifyDefaultMouseClick();
+  views::test::ButtonTestApi(workspace).NotifyDefaultMouseClick();
+  committed.Wait();
+  auto* workspace_tab = active_web_contents();
+  EXPECT_EQ(workspace_tab->GetLastCommittedURL(), target);
+  EXPECT_TRUE(IsSidebarButtonSelected(*workspace));
+  EXPECT_EQ(tabs->count(), original_count + 1);
+
+  views::test::ButtonTestApi(settings).NotifyDefaultMouseClick();
+  EXPECT_EQ(active_web_contents(), workspace_tab);
+  EXPECT_TRUE(IsSidebarButtonSelected(*workspace));
+
+  tabs->ActivateTabAt(tabs->GetIndexOfWebContents(original_tab));
+  EXPECT_FALSE(IsSidebarButtonSelected(*workspace));
+  views::test::ButtonTestApi(workspace).NotifyDefaultMouseClick();
+  EXPECT_EQ(active_web_contents(), workspace_tab);
+  EXPECT_TRUE(IsSidebarButtonSelected(*workspace));
+  EXPECT_EQ(tabs->count(), original_count + 1);
+}
+
+}  // namespace
+
 // Verifies don't crash when CloseNow() is invoked with two tabs in a browser.
 // Additionally when one of the tabs is destroyed NotifyNavigationStateChanged()
 // is invoked on the other.

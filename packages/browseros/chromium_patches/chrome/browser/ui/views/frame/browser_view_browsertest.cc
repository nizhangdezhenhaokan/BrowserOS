diff --git a/chrome/browser/ui/views/frame/browser_view_browsertest.cc b/chrome/browser/ui/views/frame/browser_view_browsertest.cc
index 219024e16b48fa7dc4e0036b98ab0757d5245fcd..b182c46cb48f2d43b8e4390bd26d51f2d7bf8c63 100644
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
@@ -37,11 +39,13 @@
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
@@ -50,7 +54,11 @@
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
@@ -72,25 +80,34 @@
 #include "components/tabs/public/split_tab_collection.h"
 #include "content/public/browser/desktop_capture_pip_utils.h"
 #include "content/public/browser/invalidate_type.h"
+#include "content/public/browser/navigation_controller.h"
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
 #include "ui/base/l10n/l10n_util.h"
 #include "ui/base/ozone_buildflags.h"
 #include "ui/base/ui_base_features.h"
+#include "ui/gfx/animation/animation_test_api.h"
 #include "ui/gfx/geometry/point.h"
+#include "ui/gfx/scoped_animation_duration_scale_mode.h"
+#include "ui/views/accessibility/view_accessibility.h"
+#include "ui/views/controls/button/image_button.h"
+#include "ui/views/test/button_test_api.h"
 #include "ui/views/test/views_test_utils.h"
 #include "url/url_constants.h"
 
@@ -387,6 +404,279 @@ class TestTabModalConfirmDialogDelegate : public TabModalConfirmDialogDelegate {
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
+  gfx::ScopedAnimationDurationScaleMode no_animation(
+      gfx::ScopedAnimationDurationScaleMode::ZERO_DURATION);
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
+  views::test::RunScheduledLayout(browser_view());
+  ASSERT_TRUE(sidebar->GetVisible());
+  EXPECT_TRUE(sidebar->expanded());
+  EXPECT_EQ(sidebar->width(), 46);
+  EXPECT_EQ(toggle->GetTooltipText(), u"收起左侧功能面板");
+
+  const auto toggle_size = toggle->GetPreferredSize({});
+  auto* const contents = browser_view()->contents_container();
+  auto* const web_view = browser_view()->GetContentsView();
+  ASSERT_TRUE(web_view);
+  const gfx::Rect expanded_bounds = contents->bounds();
+  const gfx::Rect expanded_web_bounds = web_view->GetBoundsInScreen();
+  const int expanded_minimum_width = browser_view()->GetMinimumSize().width();
+  EXPECT_EQ(contents->x(), sidebar->bounds().right());
+  gfx::Point toggle_center = toggle->GetContentsBounds().CenterPoint();
+  views::View::ConvertPointToScreen(toggle, &toggle_center);
+  EXPECT_EQ(toggle_center.x(), sidebar->GetBoundsInScreen().CenterPoint().x());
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
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_FALSE(sidebar->GetVisible());
+  EXPECT_FALSE(sidebar->expanded());
+  EXPECT_EQ(toggle->GetTooltipText(), u"展开左侧功能面板");
+  EXPECT_EQ(toggle_size, toggle->GetPreferredSize({}));
+  EXPECT_EQ(contents->width(),
+            expanded_bounds.width() + LeftSidebarView::kWidth);
+  EXPECT_EQ(contents->y(), expanded_bounds.y());
+  EXPECT_EQ(contents->height(), expanded_bounds.height());
+  const gfx::Rect collapsed_web_bounds = web_view->GetBoundsInScreen();
+  EXPECT_EQ(collapsed_web_bounds.y(), expanded_web_bounds.y());
+  EXPECT_EQ(collapsed_web_bounds.height(), expanded_web_bounds.height());
+  EXPECT_EQ(browser_view()->GetMinimumSize().width(),
+            expanded_minimum_width - LeftSidebarView::kWidth);
+
+  auto* second_view = BrowserView::GetBrowserViewForBrowser(
+      CreateBrowser(browser()->profile()));
+  ASSERT_TRUE(second_view->left_sidebar());
+  views::test::RunScheduledLayout(second_view);
+  EXPECT_TRUE(second_view->left_sidebar()->expanded());
+  EXPECT_TRUE(second_view->left_sidebar()->GetVisible());
+  auto* incognito_view =
+      BrowserView::GetBrowserViewForBrowser(CreateIncognitoBrowser());
+  EXPECT_FALSE(incognito_view->left_sidebar());
+  EXPECT_FALSE(incognito_view->toolbar()->left_sidebar_toggle_for_testing());
+  EXPECT_FALSE(sidebar->expanded());
+
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_TRUE(sidebar->GetVisible());
+  EXPECT_EQ(contents->bounds(), expanded_bounds);
+  EXPECT_EQ(web_view->GetBoundsInScreen(), expanded_web_bounds);
+}
+
+IN_PROC_BROWSER_TEST_F(BrowserViewTest, LeftSidebarAnimatesWidth) {
+  gfx::ScopedAnimationDurationScaleMode animations(
+      gfx::ScopedAnimationDurationScaleMode::NORMAL_DURATION);
+  auto force_animations = gfx::AnimationTestApi::SetRichAnimationRenderMode(
+      gfx::Animation::RichAnimationRenderMode::FORCE_ENABLED);
+
+  auto* sidebar = browser_view()->left_sidebar();
+  auto* toggle = browser_view()->toolbar()->left_sidebar_toggle_for_testing();
+  auto* contents = browser_view()->contents_container();
+  ASSERT_TRUE(sidebar);
+  ASSERT_TRUE(toggle);
+  views::test::RunScheduledLayout(browser_view());
+  const gfx::Rect expanded = contents->bounds();
+
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  ASSERT_TRUE(sidebar->IsAnimating());
+  gfx::AnimationContainerTestApi animation(
+      sidebar->animation_container_for_testing());
+  animation.IncrementTime(base::Milliseconds(90));
+  views::test::RunScheduledLayout(browser_view());
+  ASSERT_GT(sidebar->width(), 0);
+  ASSERT_LT(sidebar->width(), LeftSidebarView::kWidth);
+  const gfx::Rect partially_closed = contents->bounds();
+  EXPECT_GT(partially_closed.width(), expanded.width());
+  EXPECT_EQ(partially_closed.y(), expanded.y());
+  EXPECT_EQ(partially_closed.height(), expanded.height());
+
+  // Reverse in the middle of the transition without jumping to an endpoint.
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_EQ(contents->bounds(), partially_closed);
+  animation.IncrementTime(base::Milliseconds(300));
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_FALSE(sidebar->IsAnimating());
+  EXPECT_EQ(contents->bounds(), expanded);
+
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  animation.IncrementTime(base::Milliseconds(300));
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_FALSE(sidebar->GetVisible());
+  EXPECT_EQ(contents->width(), expanded.width() + LeftSidebarView::kWidth);
+
+  views::test::ButtonTestApi(toggle).NotifyDefaultMouseClick();
+  animation.IncrementTime(base::Milliseconds(90));
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_GT(sidebar->width(), 0);
+  EXPECT_LT(sidebar->width(), LeftSidebarView::kWidth);
+  animation.IncrementTime(base::Milliseconds(300));
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_EQ(sidebar->width(), LeftSidebarView::kWidth);
+  EXPECT_EQ(contents->bounds(), expanded);
+}
+
+IN_PROC_BROWSER_TEST_F(BrowserViewTest, LeftSidebarFrameWithSplitView) {
+  auto* sidebar = browser_view()->left_sidebar();
+  auto* overlay = browser_view()->main_shadow_overlay();
+  ASSERT_TRUE(sidebar);
+  ASSERT_TRUE(overlay);
+  views::test::RunScheduledLayout(browser_view());
+  ASSERT_TRUE(sidebar->GetVisible());
+  EXPECT_TRUE(overlay->GetVisible());
+
+  chrome::AddTabAt(browser(), GURL(), -1, true);
+  const auto split_id = browser()->tab_strip_model()->AddToNewSplit(
+      {0},
+      split_tabs::SplitTabVisualData(split_tabs::SplitTabLayout::kSideBySide),
+      split_tabs::SplitTabCreatedSource::kToolbarButton);
+
+  views::test::RunScheduledLayout(browser_view());
+  ASSERT_TRUE(browser_view()->IsInSplitView());
+  EXPECT_TRUE(sidebar->GetVisible());
+  EXPECT_FALSE(overlay->GetVisible());
+
+  browser()->tab_strip_model()->RemoveSplit(split_id);
+  views::test::RunScheduledLayout(browser_view());
+  EXPECT_FALSE(browser_view()->IsInSplitView());
+  EXPECT_TRUE(sidebar->GetVisible());
+  EXPECT_TRUE(overlay->GetVisible());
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
+  views::test::RunScheduledLayout(browser_view());
+  ASSERT_TRUE(sidebar->GetVisible());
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
+
+  const GURL start(url::kAboutBlankURL);
+  ASSERT_TRUE(ui_test_utils::NavigateToURL(browser(), start));
+  auto* original_tab = active_web_contents();
+  auto* tabs = browser()->tab_strip_model();
+
+  // An existing copy of the destination in another tab stays in place.
+  chrome::AddTabAt(browser(), target, -1, true);
+  auto* background_tab = active_web_contents();
+  ASSERT_NE(original_tab, background_tab);
+  ASSERT_TRUE(content::WaitForLoadStop(background_tab));
+  ASSERT_EQ(target, background_tab->GetLastCommittedURL());
+  tabs->ActivateTabAt(tabs->GetIndexOfWebContents(original_tab));
+  EXPECT_FALSE(IsSidebarButtonSelected(*workspace));
+
+  const int original_count = tabs->count();
+  content::TestNavigationObserver committed(original_tab);
+  views::test::ButtonTestApi(workspace).NotifyDefaultMouseClick();
+  views::test::ButtonTestApi(workspace).NotifyDefaultMouseClick();
+  ASSERT_EQ(active_web_contents(), original_tab);
+  ASSERT_EQ(tabs->count(), original_count);
+  committed.Wait();
+  EXPECT_EQ(target, original_tab->GetLastCommittedURL());
+  EXPECT_EQ(target, background_tab->GetLastCommittedURL());
+  EXPECT_TRUE(IsSidebarButtonSelected(*workspace));
+  EXPECT_EQ(tabs->count(), original_count);
+
+  views::test::ButtonTestApi(settings).NotifyDefaultMouseClick();
+  EXPECT_EQ(active_web_contents(), original_tab);
+  EXPECT_EQ(target, original_tab->GetVisibleURL());
+  EXPECT_TRUE(IsSidebarButtonSelected(*workspace));
+
+  content::TestNavigationObserver back(original_tab);
+  ASSERT_TRUE(original_tab->GetController().CanGoBack());
+  original_tab->GetController().GoBack();
+  back.Wait();
+  EXPECT_EQ(start, original_tab->GetLastCommittedURL());
+  EXPECT_EQ(active_web_contents(), original_tab);
+  EXPECT_FALSE(IsSidebarButtonSelected(*workspace));
+  EXPECT_EQ(tabs->count(), original_count);
+}
+
+}  // namespace
+
 // Verifies don't crash when CloseNow() is invoked with two tabs in a browser.
 // Additionally when one of the tabs is destroyed NotifyNavigationStateChanged()
 // is invoked on the other.

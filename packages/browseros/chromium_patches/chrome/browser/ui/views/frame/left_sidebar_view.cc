diff --git a/chrome/browser/ui/views/frame/left_sidebar_view.cc b/chrome/browser/ui/views/frame/left_sidebar_view.cc
new file mode 100644
index 0000000000000000000000000000000000000000..8da2adbd62c4714a5bfd075deddb94c253bd324d
--- /dev/null
+++ b/chrome/browser/ui/views/frame/left_sidebar_view.cc
@@ -0,0 +1,328 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/ui/views/frame/left_sidebar_view.h"
+
+#include <algorithm>
+#include <limits>
+#include <memory>
+#include <optional>
+#include <string>
+#include <string_view>
+#include <utility>
+
+#include "base/functional/bind.h"
+#include "base/numerics/safe_conversions.h"
+#include "base/time/time.h"
+#include "chrome/app/vector_icons/vector_icons.h"
+#include "chrome/browser/ui/browser.h"
+#include "chrome/browser/ui/color/chrome_color_id.h"
+#include "chrome/browser/ui/navigator/browser_navigator.h"
+#include "chrome/browser/ui/navigator/browser_navigator_params.h"
+#include "chrome/browser/ui/tabs/tab_strip_model.h"
+#include "chrome/grit/theme_resources.h"
+#include "content/public/browser/navigation_handle.h"
+#include "content/public/browser/web_contents.h"
+#include "extensions/buildflags/buildflags.h"
+#include "extensions/common/constants.h"
+#include "ui/accessibility/ax_enums.mojom.h"
+#include "ui/base/metadata/metadata_impl_macros.h"
+#include "ui/base/models/image_model.h"
+#include "ui/base/page_transition_types.h"
+#include "ui/base/resource/resource_bundle.h"
+#include "ui/compositor/layer.h"
+#include "ui/gfx/geometry/size_conversions.h"
+#include "ui/gfx/image/image_skia.h"
+#include "ui/gfx/image/image_skia_operations.h"
+#include "ui/gfx/scoped_animation_duration_scale_mode.h"
+#include "ui/views/accessibility/view_accessibility.h"
+#include "ui/views/animation/ink_drop.h"
+#include "ui/views/animation/ink_drop_host.h"
+#include "ui/views/background.h"
+#include "ui/views/controls/button/image_button.h"
+#include "ui/views/controls/highlight_path_generator.h"
+#include "ui/views/controls/scroll_view.h"
+#include "ui/views/controls/scrollbar/overlay_scroll_bar.h"
+#include "ui/views/controls/separator.h"
+#include "ui/views/layout/box_layout_view.h"
+#include "url/gurl.h"
+#include "url/origin.h"
+
+#if BUILDFLAG(ENABLE_EXTENSIONS_CORE)
+#include "chrome/browser/profiles/profile.h"
+#include "extensions/browser/extension_registry.h"
+#endif
+
+namespace {
+
+constexpr auto kSlideDuration = base::Milliseconds(260);
+constexpr int kButtonSize = 36;
+constexpr int kAppIconSize = 24;
+constexpr int kFunctionIconSize = 18;
+constexpr int kCornerRadius = 12;
+constexpr int kSpacing = 10;
+constexpr int kVerticalPadding = 12;
+constexpr int kSeparatorWidth = 32;
+
+enum class Group { kBusiness, kCapabilities, kSystem };
+
+struct SidebarItem {
+  std::u16string_view name;
+  std::string_view url;
+  Group group;
+  int image_resource = 0;
+  const gfx::VectorIcon* vector_icon = nullptr;
+};
+
+// Mirrors docs/left_sidebar_resources/sidebar_items.json in BrowserOS.
+constexpr SidebarItem kItems[] = {
+    {u"智慧小财神",
+     "chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm/app.html#/home",
+     Group::kBusiness, IDR_GENSIDEAI_SIDEBAR_FORTUNE},
+    {u"智慧共享财务平台",
+     "http://icise.sgcc.com.cn/fmp-grm/fmp-fts-bizcomponent/dap/mapp/"
+     "homepageweb/index.html",
+     Group::kBusiness, IDR_GENSIDEAI_SIDEBAR_SHARE_PLATFORM},
+    {u"数字化工作台", "http://25.75.3.185", Group::kBusiness,
+     IDR_GENSIDEAI_SIDEBAR_DIGITAL_WORKSPACE},
+    {u"技能中心",
+     "chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm/app.html#/skills",
+     Group::kCapabilities, 0, &kGensideaiSidebarSkillsIcon},
+    {u"浏览器自动化中心",
+     "chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm/app.html#/"
+     "skill-recorder",
+     Group::kCapabilities, 0, &kGensideaiSidebarAutomationIcon},
+    {u"定时任务中心",
+     "chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm/app.html#/scheduled",
+     Group::kCapabilities, 0, &kGensideaiSidebarScheduleIcon},
+    {u"设置",
+     "chrome-extension://jfpadlgdnohhlkcfimbeogeiajjcafkm/app.html#/settings/"
+     "ai",
+     Group::kSystem, 0, &kGensideaiSidebarSettingsIcon},
+};
+
+bool MatchesItem(const GURL& url, const GURL& target) {
+  if (!url.is_valid() || !target.is_valid() || url.path() != target.path()) {
+    return false;
+  }
+  if (target.SchemeIs(extensions::kExtensionScheme)) {
+    if (!url.SchemeIs(extensions::kExtensionScheme) ||
+        url.host() != target.host()) {
+      return false;
+    }
+    const std::string_view route = url.ref().substr(0, url.ref().find('?'));
+    const std::string_view entry_route = target.ref();
+    return route == entry_route ||
+           (route.starts_with(entry_route) && route[entry_route.size()] == '/');
+  }
+  return target.SchemeIsHTTPOrHTTPS() &&
+         url::Origin::Create(url).IsSameOriginWith(target);
+}
+
+bool CanOpenItem(const GURL& target, Browser& browser) {
+  if (!target.is_valid()) {
+    return false;
+  }
+  if (target.SchemeIsHTTPOrHTTPS()) {
+    return true;
+  }
+#if BUILDFLAG(ENABLE_EXTENSIONS_CORE)
+  if (target.SchemeIs(extensions::kExtensionScheme)) {
+    const auto* registry =
+        extensions::ExtensionRegistry::Get(browser.profile());
+    return registry &&
+           registry->ready_extensions().Contains(std::string(target.host()));
+  }
+#endif
+  return false;
+}
+
+std::unique_ptr<views::ImageButton> CreateItemButton(
+    const SidebarItem& item,
+    views::Button::PressedCallback callback) {
+  auto button = std::make_unique<views::ImageButton>(std::move(callback));
+  button->SetPreferredSize(gfx::Size(kButtonSize, kButtonSize));
+  button->SetFocusBehavior(views::View::FocusBehavior::ALWAYS);
+  button->SetImageHorizontalAlignment(views::ImageButton::ALIGN_CENTER);
+  button->SetImageVerticalAlignment(views::ImageButton::ALIGN_MIDDLE);
+  std::u16string name(item.name);
+  button->SetTooltipText(name);
+  button->GetViewAccessibility().SetName(std::move(name));
+  views::InstallRoundRectHighlightPathGenerator(button.get(), gfx::Insets(),
+                                                kCornerRadius);
+  auto* ink_drop = views::InkDrop::Get(button.get());
+  ink_drop->SetMode(views::InkDropHost::InkDropMode::ON);
+  ink_drop->SetBaseColor(kColorToolbarInkDrop);
+  button->SetHasInkDropActionOnClick(true);
+  button->SetShowInkDropWhenHotTracked(true);
+
+  if (item.vector_icon) {
+    button->SetImageModel(
+        views::Button::STATE_NORMAL,
+        ui::ImageModel::FromVectorIcon(
+            *item.vector_icon, kColorToolbarButtonIcon, kFunctionIconSize));
+  } else {
+    const auto* image =
+        ui::ResourceBundle::GetSharedInstance().GetImageSkiaNamed(
+            item.image_resource);
+    const float scale = static_cast<float>(kAppIconSize) /
+                        std::max(image->width(), image->height());
+    button->SetImageModel(
+        views::Button::STATE_NORMAL,
+        ui::ImageModel::FromImageSkia(
+            gfx::ImageSkiaOperations::CreateResizedImage(
+                *image, skia::ImageOperations::RESIZE_BEST,
+                gfx::ScaleToRoundedSize(image->size(), scale))));
+  }
+  return button;
+}
+
+}  // namespace
+
+LeftSidebarView::LeftSidebarView(Browser& browser)
+    : views::AnimationDelegateViews(this), browser_(browser) {
+  static_assert(std::size(kItems) == kItemCount);
+  SetVisible(false);
+  SetPaintToLayer();
+  layer()->SetFillsBoundsOpaquely(false);
+  layer()->SetMasksToBounds(true);
+  slide_animation_.SetTweenType(gfx::Tween::FAST_OUT_SLOW_IN);
+  slide_animation_.Reset(1.0);
+  GetViewAccessibility().SetRole(ax::mojom::Role::kNavigation);
+  GetViewAccessibility().SetName(u"左侧功能面板");
+
+  items_container_ = AddChildView(std::make_unique<views::View>());
+  auto* layout =
+      items_container_->SetLayoutManager(std::make_unique<views::BoxLayout>(
+          views::BoxLayout::Orientation::kVertical,
+          gfx::Insets::VH(kVerticalPadding, 0), kSpacing));
+  layout->set_cross_axis_alignment(
+      views::BoxLayout::CrossAxisAlignment::kCenter);
+
+  auto* scroll =
+      items_container_->AddChildView(std::make_unique<views::ScrollView>());
+  scroll->SetHorizontalScrollBarMode(
+      views::ScrollView::ScrollBarMode::kDisabled);
+  // Keep the full rail width available to the icons when scrolling.
+  scroll->SetVerticalScrollBar(std::make_unique<views::OverlayScrollBar>(
+      views::ScrollBar::Orientation::kVertical));
+  scroll->SetVerticalScrollBarMode(
+      views::ScrollView::ScrollBarMode::kHiddenButEnabled);
+  scroll->SetBackgroundColor(std::nullopt);
+  scroll->ClipHeightTo(0, std::numeric_limits<int>::max());
+  layout->SetFlexForView(scroll, 1);
+
+  auto* items = scroll->SetContents(std::make_unique<views::BoxLayoutView>());
+  items->SetOrientation(views::BoxLayout::Orientation::kVertical);
+  items->SetCrossAxisAlignment(views::BoxLayout::CrossAxisAlignment::kCenter);
+  items->SetBetweenChildSpacing(kSpacing);
+  items->SetMinimumCrossAxisSize(kWidth);
+
+  Group previous_group = Group::kBusiness;
+  for (size_t index = 0; index < std::size(kItems); ++index) {
+    const auto& item = kItems[index];
+    if (item.group == Group::kCapabilities && item.group != previous_group) {
+      auto* separator =
+          items->AddChildView(std::make_unique<views::Separator>());
+      separator->SetOrientation(views::Separator::Orientation::kHorizontal);
+      separator->SetPreferredLength(kSeparatorWidth);
+      separator->SetColorId(kColorToolbarSeparator);
+    }
+    auto button = CreateItemButton(
+        item, base::BindRepeating(&LeftSidebarView::OpenItem,
+                                  base::Unretained(this), index));
+    views::View* group =
+        item.group == Group::kSystem ? items_container_.get() : items;
+    buttons_[index] = group->AddChildView(std::move(button));
+    previous_group = item.group;
+  }
+
+  browser.tab_strip_model()->AddObserver(this);
+  Observe(browser.tab_strip_model()->GetActiveWebContents());
+  UpdateSelection();
+}
+
+LeftSidebarView::~LeftSidebarView() = default;
+
+void LeftSidebarView::Toggle() {
+  expanded_ = !expanded_;
+  const auto duration = gfx::Animation::RichAnimationDuration(kSlideDuration);
+  if (duration.is_zero() || gfx::ScopedAnimationDurationScaleMode::is_zero()) {
+    slide_animation_.Reset(expanded_ ? 1.0 : 0.0);
+    return;
+  }
+
+  slide_animation_.SetSlideDuration(duration);
+  if (expanded_) {
+    slide_animation_.Show();
+  } else {
+    slide_animation_.Hide();
+  }
+}
+
+int LeftSidebarView::GetVisibleWidth() const {
+  return base::ClampRound(kWidth * slide_animation_.GetCurrentValue());
+}
+
+void LeftSidebarView::Layout(PassKey) {
+  // Reveal fixed-size buttons from the leading edge of the viewport.
+  items_container_->SetBounds(width() - kWidth, 0, kWidth, height());
+  LayoutSuperclass<views::View>(this);
+}
+
+void LeftSidebarView::AnimationProgressed(const gfx::Animation* animation) {
+  InvalidateLayout();
+}
+
+void LeftSidebarView::OpenItem(size_t index) {
+  const GURL target(kItems[index].url);
+  if (!CanOpenItem(target, *browser_)) {
+    return;
+  }
+
+  auto* active = browser_->tab_strip_model()->GetActiveWebContents();
+  // The visible URL includes a pending navigation to the same destination.
+  if (!active || MatchesItem(active->GetVisibleURL(), target)) {
+    return;
+  }
+
+  NavigateParams params(&*browser_, target, ui::PAGE_TRANSITION_AUTO_BOOKMARK);
+  params.source_contents = active;
+  params.disposition = WindowOpenDisposition::CURRENT_TAB;
+  Navigate(&params);
+}
+
+void LeftSidebarView::UpdateSelection() {
+  for (size_t index = 0; index < std::size(kItems); ++index) {
+    const bool selected =
+        web_contents() && MatchesItem(web_contents()->GetLastCommittedURL(),
+                                      GURL(kItems[index].url));
+    auto* button = buttons_[index].get();
+    button->GetViewAccessibility().SetIsSelected(selected);
+    button->SetBackground(
+        selected ? views::CreateRoundedRectBackground(
+                       kColorToolbarBackgroundSubtleEmphasis, kCornerRadius)
+                 : nullptr);
+  }
+}
+
+void LeftSidebarView::OnTabStripModelChanged(
+    TabStripModel* tab_strip_model,
+    const TabStripModelChange& change,
+    const TabStripSelectionChange& selection) {
+  if (selection.active_tab_changed()) {
+    Observe(selection.new_contents);
+    UpdateSelection();
+  }
+}
+
+void LeftSidebarView::DidFinishNavigation(
+    content::NavigationHandle* navigation) {
+  if (navigation->HasCommitted() && navigation->IsInPrimaryMainFrame()) {
+    UpdateSelection();
+  }
+}
+
+BEGIN_METADATA(LeftSidebarView)
+END_METADATA

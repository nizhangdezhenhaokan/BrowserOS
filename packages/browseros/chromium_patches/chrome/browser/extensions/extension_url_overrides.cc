diff --git a/chrome/browser/extensions/extension_url_overrides.cc b/chrome/browser/extensions/extension_url_overrides.cc
--- a/chrome/browser/extensions/extension_url_overrides.cc
+++ b/chrome/browser/extensions/extension_url_overrides.cc
@@ -20,12 +20,14 @@
 #include "base/strings/utf_string_conversions.h"
 #include "base/task/single_thread_task_runner.h"
 #include "base/values.h"
+#include "chrome/browser/browseros/core/browseros_constants.h"
 #include "chrome/browser/extensions/extension_tab_util.h"
 #include "chrome/browser/profiles/profile.h"
 #include "chrome/common/chrome_switches.h"
 #include "chrome/common/extensions/extension_constants.h"
 #include "chrome/common/url_constants.h"
 #include "chrome/common/webui_url_constants.h"
+#include "chrome/grit/theme_resources.h"
 #include "components/favicon/core/favicon_service.h"
 #include "components/favicon_base/favicon_util.h"
 #include "components/pref_registry/pref_registry_syncable.h"
@@ -40,6 +42,7 @@
 #include "extensions/browser/extension_util.h"
 #include "extensions/browser/image_loader.h"
 #include "extensions/buildflags/buildflags.h"
+#include "extensions/common/constants.h"
 #include "extensions/common/extension.h"
 #include "extensions/common/extension_resource.h"
 #include "extensions/common/icons/extension_icon_set.h"
@@ -48,6 +51,7 @@
 #include "net/base/file_stream.h"
 #include "third_party/skia/include/core/SkBitmap.h"
 #include "ui/base/page_transition_types.h"
+#include "ui/base/resource/resource_bundle.h"
 #include "ui/base/resource/resource_scale_factor.h"
 #include "ui/gfx/codec/png_codec.h"
 #include "ui/gfx/favicon_size.h"
@@ -606,6 +610,22 @@
     return;
   }

+  // Native favicon consumers bypass the HTML favicon. Give AgentUI its
+  // product icon while extension actions and sidepanel pages keep the robot.
+  if (page_url.SchemeIs(extensions::kExtensionScheme) &&
+      extension->id() == browseros::kAgentExtensionId &&
+      page_url.path() == "/app.html") {
+    gfx::ImageSkia product_icon(
+        ui::ResourceBundle::GetSharedInstance()
+            .GetImageNamed(IDR_PRODUCT_LOGO_16)
+            .AsImageSkia());
+    for (float scale : favicon_base::GetFaviconScales()) {
+      product_icon.GetRepresentation(scale);
+    }
+    RunFaviconCallbackAsync(std::move(callback), gfx::Image(product_icon));
+    return;
+  }
+
   // Fetch resources for all supported scale factors for which there are
   // resources. Load image reps for all supported scale factors (in addition to
   // 1x) immediately instead of in an as needed fashion to be consistent with

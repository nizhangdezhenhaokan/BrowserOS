diff --git a/chrome/browser/ui/webui/side_panel/customize_chrome/customize_chrome_ui.cc b/chrome/browser/ui/webui/side_panel/customize_chrome/customize_chrome_ui.cc
index 372515124a..d19a2b66c0 100644
--- a/chrome/browser/ui/webui/side_panel/customize_chrome/customize_chrome_ui.cc
+++ b/chrome/browser/ui/webui/side_panel/customize_chrome/customize_chrome_ui.cc
@@ -10,6 +10,7 @@
 #include "base/rand_util.h"
 #include "chrome/browser/autocomplete/aim_eligibility_service_factory.h"
 #include "chrome/browser/bad_message.h"
+#include "chrome/browser/browseros/core/browseros_product.h"
 #include "chrome/browser/image_fetcher/image_decoder_impl.h"
 #include "chrome/browser/new_tab_page/new_tab_page_util.h"
 #include "chrome/browser/profiles/profile.h"
@@ -282,8 +283,9 @@ CustomizeChromeUI::CustomizeChromeUI(content::WebUI* web_ui)
 
   source->AddBoolean(
       "extensionsCardEnabled",
-      base::FeatureList::IsEnabled(
-          ntp_features::kCustomizeChromeSidePanelExtensionsCard));
+      !browseros::IsBrowserOSProduct() &&
+          base::FeatureList::IsEnabled(
+              ntp_features::kCustomizeChromeSidePanelExtensionsCard));
 
   source->AddBoolean(
       "ntpNextFeaturesEnabled",

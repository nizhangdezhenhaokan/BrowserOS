diff --git a/chrome/browser/ui/extensions/extension_action_view_model.cc b/chrome/browser/ui/extensions/extension_action_view_model.cc
index 1bf0ff5d38..afb59aebb9 100644
--- a/chrome/browser/ui/extensions/extension_action_view_model.cc
+++ b/chrome/browser/ui/extensions/extension_action_view_model.cc
@@ -411,6 +411,13 @@ bool ExtensionActionViewModel::IsEnabled(
     return false;
   }
 
+#if BUILDFLAG(ENABLE_EXTENSIONS)
+  if (extensions::side_panel_util::IsBrowserOSAgentSidePanelBlocked(
+          extension_->id(), web_contents)) {
+    return false;
+  }
+#endif
+
   int tab_id = sessions::SessionTabHelper::IdForTab(web_contents).id();
   if (extension_action_->GetIsVisible(tab_id)) {
     return true;
@@ -781,6 +788,14 @@ ExtensionActionViewModel::GetIconImageSource(content::WebContents* web_contents,
   }
   image_source->SetBadge(std::move(badge));
 
+#if BUILDFLAG(ENABLE_EXTENSIONS)
+  if (extensions::side_panel_util::IsBrowserOSAgentSidePanelBlocked(
+          extension_->id(), web_contents)) {
+    image_source->set_grayscale(true);
+    return image_source;
+  }
+#endif
+
   // We only grayscale the icon if it cannot interact with the page and the icon
   // is disabled.
   bool action_is_visible = extension_action_->GetIsVisible(tab_id);

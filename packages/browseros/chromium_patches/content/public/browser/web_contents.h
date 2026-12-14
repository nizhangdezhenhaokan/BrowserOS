diff --git a/content/public/browser/web_contents.h b/content/public/browser/web_contents.h
index a4ef44c43e..b3182d6f26 100644
--- a/content/public/browser/web_contents.h
+++ b/content/public/browser/web_contents.h
@@ -605,7 +605,12 @@ class WebContents : public PageNavigator, public base::SupportsUserData {
   //   crosses an origin, site, or fencedframe boundary. Note that even if a
   //   descendant goes back to being same origin (A -> B -> A) case, the
   //   descendant will be skipped.
-  enum class AXTreeSnapshotPolicy { kAll, kSameOriginDirectDescendants };
+  // - kPrimaryMainFrameOnly restricts the snapshot to the selected document.
+  enum class AXTreeSnapshotPolicy {
+    kAll,
+    kSameOriginDirectDescendants,
+    kPrimaryMainFrameOnly,
+  };
 
   // Request a one-time snapshot of the accessibility tree without changing the
   // accessibility mode. See RenderFrame::CreateAXTreeSnapshotter for

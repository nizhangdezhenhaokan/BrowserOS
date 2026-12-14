diff --git a/content/browser/web_contents/web_contents_impl.cc b/content/browser/web_contents/web_contents_impl.cc
index 7edad76e87..b4097943ca 100644
--- a/content/browser/web_contents/web_contents_impl.cc
+++ b/content/browser/web_contents/web_contents_impl.cc
@@ -2333,6 +2333,12 @@ void WebContentsImpl::RequestAXTreeSnapshot(AXTreeSnapshotCallback callback,
         switch (policy) {
           case AXTreeSnapshotPolicy::kAll:
             break;
+          case AXTreeSnapshotPolicy::kPrimaryMainFrameOnly:
+            // 主文档授予不包含任何子文档，即使 iframe 同源。
+            if (rfh != GetPrimaryMainFrame()) {
+              return FrameIterationAction::kSkipChildren;
+            }
+            break;
           case AXTreeSnapshotPolicy::kSameOriginDirectDescendants:
             if (GetPrimaryMainFrame()->GetSiteInstance() !=
                     rfh->GetSiteInstance() ||

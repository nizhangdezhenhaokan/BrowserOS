diff --git a/components/password_manager/core/browser/password_manager_client.h b/components/password_manager/core/browser/password_manager_client.h
index 0512d1fb50..994ee49878 100644
--- a/components/password_manager/core/browser/password_manager_client.h
+++ b/components/password_manager/core/browser/password_manager_client.h
@@ -161,6 +161,10 @@ class PasswordManagerClient {
       const url::Origin& origin,
       base::optional_ref<const GURL> url) const;
 
+  // A save-only embedder can observe submitted forms but must never send a
+  // stored credential back into the embedded document.
+  virtual bool IsPasswordSavingOnly() const;
+
   // Checks if filling is enabled on the current page.
   // Convenience helper that calls the 2-argument version with std::nullopt.
   // TODO(crbug.com/523735038): Clean up the helper and remove the `url`

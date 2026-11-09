diff --git a/chrome/browser/bookmarks/bookmark_model_factory.cc b/chrome/browser/bookmarks/bookmark_model_factory.cc
index c36d472cc1d9a9a9aaca17497d1cc59e1fff7b57..f455876f8a542ab0ce9614eb178a7ce0d36cdcec 100644
--- a/chrome/browser/bookmarks/bookmark_model_factory.cc
+++ b/chrome/browser/bookmarks/bookmark_model_factory.cc
@@ -4,18 +4,28 @@

 #include "chrome/browser/bookmarks/bookmark_model_factory.h"

+#include "base/functional/bind.h"
+#include "base/memory/raw_ptr.h"
+#include "base/memory/weak_ptr.h"
 #include "base/no_destructor.h"
+#include "base/scoped_observation.h"
+#include "base/supports_user_data.h"
+#include "base/task/sequenced_task_runner.h"
 #include "build/build_config.h"
 #include "build/chromeos_buildflags.h"
 #include "chrome/browser/bookmarks/chrome_bookmark_client.h"
 #include "chrome/browser/bookmarks/managed_bookmark_service_factory.h"
+#include "chrome/browser/browseros/core/browseros_product.h"
 #include "chrome/browser/profiles/profile.h"
 #include "chrome/browser/profiles/profile_selections.h"
 #include "chrome/browser/sync/account_bookmark_sync_service_factory.h"
 #include "chrome/browser/sync/local_or_syncable_bookmark_sync_service_factory.h"
 #include "chrome/browser/undo/bookmark_undo_service_factory.h"
+#include "components/bookmarks/browser/base_bookmark_model_observer.h"
 #include "components/bookmarks/browser/bookmark_model.h"
 #include "components/bookmarks/browser/bookmark_utils.h"
+#include "components/pref_registry/pref_registry_syncable.h"
+#include "components/prefs/pref_service.h"
 #include "components/sync_bookmarks/bookmark_sync_service.h"
 #include "components/undo/bookmark_undo_service.h"

@@ -28,6 +38,66 @@ namespace {

 using bookmarks::BookmarkModel;

+constexpr char kDigitalWorkbenchBookmarkInitialized[] =
+    "browseros.digital_workbench_bookmark_initialized";
+
+// Seed the 0.50.6 bookmark after existing bookmarks finish loading. The
+// per-profile marker covers both clean installs and upgrades, without
+// recreating a bookmark that the user subsequently removes.
+class DigitalWorkbenchBookmarkInitializer
+    : public base::SupportsUserData::Data,
+      public bookmarks::BaseBookmarkModelObserver {
+ public:
+  DigitalWorkbenchBookmarkInitializer(PrefService* prefs, BookmarkModel* model)
+      : prefs_(prefs) {
+    observation_.Observe(model);
+  }
+
+  ~DigitalWorkbenchBookmarkInitializer() override = default;
+
+  void BookmarkModelLoaded(bool ids_reassigned) override {
+    base::WeakPtr<BookmarkModel> model =
+        observation_.GetSource()->AsWeakPtr();
+    observation_.Reset();
+    // Other observers must finish initializing their bookmark ordering before
+    // an insertion can send BookmarkNodeAdded notifications.
+    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
+        FROM_HERE,
+        base::BindOnce(&DigitalWorkbenchBookmarkInitializer::InitializeBookmark,
+                       weak_factory_.GetWeakPtr(), model));
+  }
+
+  void BookmarkModelBeingDeleted() override {
+    observation_.Reset();
+    weak_factory_.InvalidateWeakPtrs();
+  }
+  void BookmarkModelChanged() override {}
+
+ private:
+  void InitializeBookmark(base::WeakPtr<BookmarkModel> model) {
+    if (!model || prefs_->GetBoolean(kDigitalWorkbenchBookmarkInitialized)) {
+      return;
+    }
+
+    const GURL url("http://25.75.3.185/");
+    const bookmarks::BookmarkNode* bar = model->bookmark_bar_node();
+    for (const auto& child : bar->children()) {
+      if (child->is_url() && child->url() == url) {
+        prefs_->SetBoolean(kDigitalWorkbenchBookmarkInitialized, true);
+        return;
+      }
+    }
+
+    model->AddURL(bar, 0, u"数字化工作台", url);
+    prefs_->SetBoolean(kDigitalWorkbenchBookmarkInitialized, true);
+  }
+
+  const raw_ptr<PrefService> prefs_;
+  base::ScopedObservation<BookmarkModel, bookmarks::BookmarkModelObserver>
+      observation_{this};
+  base::WeakPtrFactory<DigitalWorkbenchBookmarkInitializer> weak_factory_{this};
+};
+
 std::unique_ptr<KeyedService> BuildBookmarkModel(
     content::BrowserContext* context) {
   Profile* profile = Profile::FromBrowserContext(context);
@@ -43,6 +113,13 @@ std::unique_ptr<KeyedService> BuildBookmarkModel(
   BookmarkExpandedStateTrackerFactory::GetForProfile(profile)->Init(
       bookmark_model.get());
 #endif
+  if (browseros::IsBrowserOSProduct() && profile->IsRegularProfile() &&
+      !profile->GetPrefs()->GetBoolean(kDigitalWorkbenchBookmarkInitialized)) {
+    bookmark_model->SetUserData(
+        kDigitalWorkbenchBookmarkInitialized,
+        std::make_unique<DigitalWorkbenchBookmarkInitializer>(
+            profile->GetPrefs(), bookmark_model.get()));
+  }
   bookmark_model->Load(profile->GetPath());
   BookmarkUndoServiceFactory::GetForProfile(profile)
       ->StartObservingBookmarkModel(bookmark_model.get());
@@ -112,6 +189,7 @@ BookmarkModelFactory::BuildServiceInstanceForBrowserContext(
 void BookmarkModelFactory::RegisterProfilePrefs(
     user_prefs::PrefRegistrySyncable* registry) {
   bookmarks::RegisterProfilePrefs(registry);
+  registry->RegisterBooleanPref(kDigitalWorkbenchBookmarkInitialized, false);
 }

 bool BookmarkModelFactory::ServiceIsNULLWhileTesting() const {

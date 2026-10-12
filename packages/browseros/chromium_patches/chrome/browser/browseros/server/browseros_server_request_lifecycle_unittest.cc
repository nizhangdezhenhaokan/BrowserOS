diff --git a/chrome/browser/browseros/server/browseros_server_request_lifecycle_unittest.cc b/chrome/browser/browseros/server/browseros_server_request_lifecycle_unittest.cc
new file mode 100644
index 0000000000000000000000000000000000000000..276812c19528d0249b8d32299e30e30636d85060
--- /dev/null
+++ b/chrome/browser/browseros/server/browseros_server_request_lifecycle_unittest.cc
@@ -0,0 +1,213 @@
+#include "chrome/browser/browseros/server/browseros_server_manager.h"
+
+#include <memory>
+#include <utility>
+#include <vector>
+
+#include "base/functional/bind.h"
+#include "base/functional/callback_helpers.h"
+#include "base/memory/raw_ptr.h"
+#include "base/test/task_environment.h"
+#include "chrome/browser/browseros/server/health_checker_impl.h"
+#include "chrome/browser/browseros/server/test/mock_health_checker.h"
+#include "chrome/browser/browseros/server/test/mock_process_controller.h"
+#include "chrome/browser/browseros/server/test/mock_server_state_store.h"
+#include "net/base/net_errors.h"
+#include "net/traffic_annotation/network_traffic_annotation_test_helper.h"
+#include "services/network/public/cpp/resource_request.h"
+#include "services/network/public/cpp/simple_url_loader.h"
+#include "services/network/public/cpp/url_loader_completion_status.h"
+#include "services/network/public/cpp/weak_wrapper_shared_url_loader_factory.h"
+#include "services/network/test/test_url_loader_factory.h"
+#include "testing/gmock/include/gmock/gmock.h"
+#include "testing/gtest/include/gtest/gtest.h"
+#include "url/gurl.h"
+
+namespace browseros {
+
+class HealthCheckerRequestLifecycleTest : public testing::Test {
+ protected:
+  base::OnceCallback<void(bool)> CountCompletion() {
+    return base::BindOnce(
+        [](int* completions, bool success) {
+          EXPECT_TRUE(success);
+          ++*completions;
+        },
+        &completions_);
+  }
+
+  base::test::TaskEnvironment task_environment_;
+  network::TestURLLoaderFactory factory_;
+  HealthCheckerImpl checker_{factory_.GetSafeWeakWrapper()};
+  int completions_ = 0;
+};
+
+TEST_F(HealthCheckerRequestLifecycleTest, CancelDisconnectsRequestAndAllowsReuse) {
+  checker_.CheckHealth(9000, "/health", CountCompletion());
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9000/health"));
+
+  checker_.Cancel();
+  EXPECT_EQ(0, factory_.NumPending());
+  EXPECT_EQ(0, completions_);
+
+  checker_.CheckHealth(9001, "/health", CountCompletion());
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9001/health"));
+  ASSERT_TRUE(factory_.SimulateResponseForPendingRequest(
+      "http://127.0.0.1:9001/health", ""));
+  task_environment_.RunUntilIdle();
+  EXPECT_EQ(1, completions_);
+  EXPECT_EQ(0, factory_.NumPending());
+}
+
+TEST_F(HealthCheckerRequestLifecycleTest, NewCheckCancelsPreviousRequest) {
+  checker_.CheckHealth(9000, "/health", CountCompletion());
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9000/health"));
+
+  checker_.CheckHealth(9001, "/health", CountCompletion());
+  EXPECT_FALSE(factory_.IsPending("http://127.0.0.1:9000/health"));
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9001/health"));
+  ASSERT_TRUE(factory_.SimulateResponseForPendingRequest(
+      "http://127.0.0.1:9001/health", ""));
+  task_environment_.RunUntilIdle();
+  EXPECT_EQ(1, completions_);
+}
+
+TEST_F(HealthCheckerRequestLifecycleTest, DestructionCancelsQueuedCompletion) {
+  auto checker =
+      std::make_unique<HealthCheckerImpl>(factory_.GetSafeWeakWrapper());
+  checker->CheckHealth(9000, "/health", CountCompletion());
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9000/health"));
+  auto* pending = factory_.GetPendingRequest(0);
+  ASSERT_TRUE(pending);
+  pending->client->OnComplete(
+      network::URLLoaderCompletionStatus(net::ERR_FAILED));
+
+  checker.reset();
+  task_environment_.RunUntilIdle();
+  EXPECT_EQ(0, completions_);
+  EXPECT_EQ(0, factory_.NumPending());
+}
+
+class BrowserOSServerManagerRequestLifecycleTest : public testing::Test {
+ protected:
+  void SetUp() override {
+    auto checker = std::make_unique<testing::NiceMock<MockHealthChecker>>();
+    checker_ = checker.get();
+    ON_CALL(*checker_, CheckHealth(testing::_, testing::_, testing::_))
+        .WillByDefault(
+            [this](int, const std::string&, base::OnceCallback<void(bool)> reply) {
+              health_replies_.push_back(std::move(reply));
+            });
+    ON_CALL(*checker_, Cancel()).WillByDefault([this] { ++cancellations_; });
+    manager_ = new BrowserOSServerManager(
+        std::make_unique<testing::NiceMock<MockProcessController>>(),
+        std::make_unique<testing::NiceMock<MockServerStateStore>>(),
+        std::move(checker), nullptr, nullptr);
+    BeginGeneration();
+  }
+
+  void TearDown() override {
+    BrowserOSServerManager* manager = manager_.get();
+    manager_ = nullptr;
+    checker_ = nullptr;
+    delete manager;
+  }
+
+  void BeginGeneration() {
+    manager_->started_ = true;
+    manager_->is_running_ = true;
+    ++manager_->process_generation_;
+  }
+
+  void CheckHealth() { manager_->CheckServerHealth(); }
+
+  bool HealthCheckPending() const {
+    return manager_->health_check_in_progress_;
+  }
+
+  void TerminateForRestart() {
+    manager_->TerminateBrowserOSProcess(base::DoNothing());
+  }
+
+  void StartReadinessRequest() {
+    auto request = std::make_unique<network::ResourceRequest>();
+    request->url = GURL("http://127.0.0.1:9000/readiness");
+    manager_->readiness_loader_ = network::SimpleURLLoader::Create(
+        std::move(request), TRAFFIC_ANNOTATION_FOR_TESTS);
+    manager_->readiness_loader_->DownloadToString(
+        &factory_,
+        base::BindOnce(&BrowserOSServerManager::OnReadinessChecked,
+                       manager_->weak_factory_.GetWeakPtr(),
+                       ServerInstallation(), manager_->process_generation_),
+        4096);
+  }
+
+  void DeliverStaleReadiness() {
+    manager_->OnReadinessChecked(ServerInstallation(),
+                                manager_->process_generation_ - 1,
+                                std::nullopt);
+  }
+
+  base::test::TaskEnvironment task_environment_;
+  network::TestURLLoaderFactory factory_;
+  raw_ptr<MockHealthChecker> checker_ = nullptr;
+  raw_ptr<BrowserOSServerManager> manager_ = nullptr;
+  std::vector<base::OnceCallback<void(bool)>> health_replies_;
+  int cancellations_ = 0;
+};
+
+TEST_F(BrowserOSServerManagerRequestLifecycleTest,
+       StopCancelsRequestsAndIgnoresOldHealthReplyAfterRestart) {
+  CheckHealth();
+  ASSERT_EQ(1u, health_replies_.size());
+  StartReadinessRequest();
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9000/readiness"));
+
+  manager_->Stop();
+  EXPECT_GT(cancellations_, 0);
+  EXPECT_FALSE(HealthCheckPending());
+  EXPECT_EQ(0, factory_.NumPending());
+
+  BeginGeneration();
+  CheckHealth();
+  ASSERT_EQ(2u, health_replies_.size());
+  std::move(health_replies_[0]).Run(true);
+  EXPECT_TRUE(HealthCheckPending());
+  std::move(health_replies_[1]).Run(true);
+  EXPECT_FALSE(HealthCheckPending());
+}
+
+TEST_F(BrowserOSServerManagerRequestLifecycleTest,
+       TerminationCancelsRequestsBeforeReplacementGeneration) {
+  CheckHealth();
+  ASSERT_EQ(1u, health_replies_.size());
+  StartReadinessRequest();
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9000/readiness"));
+
+  TerminateForRestart();
+  EXPECT_GT(cancellations_, 0);
+  EXPECT_FALSE(HealthCheckPending());
+  EXPECT_EQ(0, factory_.NumPending());
+
+  BeginGeneration();
+  CheckHealth();
+  ASSERT_EQ(2u, health_replies_.size());
+  std::move(health_replies_[0]).Run(false);
+  EXPECT_TRUE(HealthCheckPending());
+  std::move(health_replies_[1]).Run(true);
+  EXPECT_FALSE(HealthCheckPending());
+}
+
+TEST_F(BrowserOSServerManagerRequestLifecycleTest,
+       StaleReadinessReplyDoesNotCancelCurrentRequest) {
+  StartReadinessRequest();
+  ASSERT_TRUE(factory_.IsPending("http://127.0.0.1:9000/readiness"));
+
+  DeliverStaleReadiness();
+
+  EXPECT_TRUE(factory_.IsPending("http://127.0.0.1:9000/readiness"));
+  manager_->Stop();
+  EXPECT_EQ(0, factory_.NumPending());
+}
+
+}

diff --git a/chrome/browser/browseros/core/temporary_credentials_unittest.cc b/chrome/browser/browseros/core/temporary_credentials_unittest.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/core/temporary_credentials_unittest.cc
@@ -0,0 +1,114 @@
+// Copyright 2026 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+#include "chrome/browser/browseros/core/temporary_credentials.h"
+
+#include "base/json/json_reader.h"
+#include "base/test/task_environment.h"
+#include "base/uuid.h"
+#include "testing/gtest/include/gtest/gtest.h"
+
+namespace browseros {
+namespace {
+TEST(TemporaryCredentialsTest,
+     IsolatesOwnersConversationsAndSkillsAndReusesReferences) {
+  TemporaryCredentials store;
+  int owner_a = 0, owner_b = 0;
+  const auto a = store.ContextForOwner(&owner_a);
+  const auto b = store.ContextForOwner(&owner_b);
+  const auto conversation = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  auto request = store.Request(a, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(request);
+  EXPECT_EQ(request->status, "pending");
+  EXPECT_FALSE(store.PendingForOwner(&owner_b, conversation));
+  EXPECT_FALSE(store.Status(b, request->request_id));
+  EXPECT_FALSE(store.Submit(&owner_b, request->request_id, "account-fixture",
+                            "password-fixture"));
+  EXPECT_TRUE(store.Submit(&owner_a, request->request_id, "account-fixture",
+                           "  原样密码-fixture  "));
+  EXPECT_FALSE(store.Submit(&owner_a, request->request_id, "other", "other"));
+  auto ready = store.Request(a, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(ready);
+  EXPECT_EQ(ready->status, "ready");
+  EXPECT_FALSE(ready->credential_ref.empty());
+  EXPECT_EQ(ready->request_id, request->request_id);
+  auto input = store.PrepareInput(
+      a, conversation, ready->credential_ref, "trigger-finance-audit",
+      R"({"scenario":"finance_single","cert_no":"000123"})");
+  ASSERT_TRUE(input);
+  auto json = base::JSONReader::ReadDict(input->json, base::JSON_PARSE_RFC);
+  ASSERT_TRUE(json);
+  EXPECT_EQ(*json->FindString("account"), "account-fixture");
+  EXPECT_EQ(*json->FindString("password"), "  原样密码-fixture  ");
+  EXPECT_EQ(*json->FindString("cert_no"), "000123");
+  EXPECT_FALSE(store.PrepareInput(b, conversation, ready->credential_ref,
+                                  "trigger-finance-audit",
+                                  R"({"scenario":"finance"})"));
+  EXPECT_FALSE(
+      store.PrepareInput(a, base::Uuid::GenerateRandomV4().AsLowercaseString(),
+                         ready->credential_ref, "trigger-finance-audit",
+                         R"({"scenario":"finance"})"));
+  EXPECT_FALSE(store.Request(a, conversation, "arbitrary-skill"));
+  EXPECT_FALSE(store.PrepareInput(
+      a, conversation, ready->credential_ref, "trigger-finance-audit",
+      R"({"scenario":"finance","password":"override"})"));
+  EXPECT_FALSE(store.PrepareInput(
+      a, conversation, ready->credential_ref, "trigger-finance-audit",
+      R"({"scenario":"lastpay","cert_no":"000123"})"));
+}
+
+TEST(TemporaryCredentialsTest,
+     CancellationReplacementAndBrowserCloseInvalidateReferences) {
+  TemporaryCredentials store;
+  int owner = 0;
+  const auto context = store.ContextForOwner(&owner);
+  const auto conversation = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  auto request = store.Request(context, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(request);
+  EXPECT_TRUE(store.CancelForOwner(&owner, request->request_id));
+  EXPECT_FALSE(store.Submit(&owner, request->request_id, "account-fixture",
+                            "password-fixture"));
+  auto next = store.Request(context, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(next);
+  ASSERT_TRUE(store.Submit(&owner, next->request_id, "account-fixture",
+                           "password-fixture"));
+  auto ready = store.Status(context, next->request_id);
+  ASSERT_TRUE(ready);
+  auto input =
+      store.PrepareInput(context, conversation, ready->credential_ref,
+                         "trigger-finance-audit", R"({"scenario":"finance"})");
+  ASSERT_TRUE(input);
+  EXPECT_FALSE(input->revoked->load());
+  EXPECT_TRUE(
+      store.Request(context, conversation, "trigger-finance-audit", true));
+  EXPECT_TRUE(input->revoked->load());
+  EXPECT_FALSE(store.PrepareInput(context, conversation, ready->credential_ref,
+                                  "trigger-finance-audit",
+                                  R"({"scenario":"finance"})"));
+  store.ClearOwner(&owner);
+  EXPECT_FALSE(store.Request(context, conversation, "trigger-finance-audit"));
+  EXPECT_NE(context, store.ContextForOwner(&owner));
+}
+TEST(TemporaryCredentialsTest,
+     ExpiresPendingFormsAndReclaimsCancelledRequests) {
+  base::test::TaskEnvironment tasks(
+      base::test::TaskEnvironment::TimeSource::MOCK_TIME);
+  TemporaryCredentials store;
+  int owner = 0;
+  const auto context = store.ContextForOwner(&owner);
+  const auto conversation = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  auto pending = store.Request(context, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(pending);
+  tasks.FastForwardBy(base::Minutes(11));
+  EXPECT_EQ(store.Status(context, pending->request_id)->status, "expired");
+  EXPECT_FALSE(
+      store.Submit(&owner, pending->request_id, "account", "password"));
+  for (int i = 0; i < 140; ++i) {
+    auto next = store.Request(context, conversation, "trigger-finance-audit");
+    ASSERT_TRUE(next);
+    EXPECT_TRUE(store.CancelForOwner(&owner, next->request_id));
+  }
+  EXPECT_TRUE(store.Request(context, conversation, "trigger-finance-audit"));
+}
+}  // namespace
+}  // namespace browseros

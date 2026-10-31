diff --git a/chrome/browser/browseros/core/temporary_credentials_unittest.cc b/chrome/browser/browseros/core/temporary_credentials_unittest.cc
new file mode 100644
--- /dev/null
+++ b/chrome/browser/browseros/core/temporary_credentials_unittest.cc
@@ -0,0 +1,228 @@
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
+     ProvidesInlineCredentialsBeforeAFormAndRevokesOnClose) {
+  TemporaryCredentials store;
+  int owner = 0;
+  const auto context = store.ContextForOwner(&owner);
+  const auto conversation = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  ASSERT_TRUE(store.Provide(&owner, "trigger-finance-audit", "inline-account",
+                            "  inline-password  "));
+  EXPECT_FALSE(store.PendingForOwner(&owner, conversation));
+  auto ready = store.Request(context, conversation, "trigger-finance-audit",
+                             false, true);
+  ASSERT_TRUE(ready);
+  ASSERT_EQ(ready->status, "ready");
+  auto input =
+      store.PrepareInput(context, conversation, ready->credential_ref,
+                         "trigger-finance-audit", R"({"scenario":"finance"})");
+  ASSERT_TRUE(input);
+  EXPECT_EQ(input->account, "inline-account");
+  EXPECT_EQ(input->password, "  inline-password  ");
+  EXPECT_FALSE(store.Provide(&owner, "trigger-finance-audit", "", "invalid"));
+  EXPECT_FALSE(input->revoked->load());
+  EXPECT_FALSE(store.Provide(&owner, "arbitrary", "other", "other"));
+  EXPECT_FALSE(
+      store.Provide(nullptr, "trigger-finance-audit", "other", "other"));
+  store.ClearOwner(&owner);
+  EXPECT_TRUE(input->revoked->load());
+}
+
+TEST(TemporaryCredentialsTest,
+     InlineSubmissionSettlesPendingFormsAndReplacesOldCredentials) {
+  TemporaryCredentials store;
+  int owner = 0;
+  const auto context = store.ContextForOwner(&owner);
+  const auto conversation = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  auto pending = store.Request(context, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(pending);
+  ASSERT_TRUE(
+      store.Provide(&owner, "trigger-finance-audit", "first", "password"));
+  auto ready = store.Status(context, pending->request_id);
+  ASSERT_TRUE(ready);
+  EXPECT_EQ(ready->status, "ready");
+  ASSERT_TRUE(store.Provide(&owner, "trigger-finance-audit", "second", "new"));
+  EXPECT_FALSE(store.PrepareInput(context, conversation, ready->credential_ref,
+                                  "trigger-finance-audit",
+                                  R"({"scenario":"finance"})"));
+  auto updated = store.Request(context, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(updated);
+  auto input =
+      store.PrepareInput(context, conversation, updated->credential_ref,
+                         "trigger-finance-audit", R"({"scenario":"finance"})");
+  ASSERT_TRUE(input);
+  EXPECT_EQ(input->account, "second");
+}
+
+TEST(TemporaryCredentialsTest,
+     IsolatesOwnersAndSkillsAndReusesAcrossConversations) {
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
+  const auto other_conversation =
+      base::Uuid::GenerateRandomV4().AsLowercaseString();
+  const auto reused = store.Request(a, other_conversation,
+                                    "trigger-finance-audit", false, true);
+  ASSERT_TRUE(reused);
+  EXPECT_EQ(reused->credential_ref, ready->credential_ref);
+  EXPECT_TRUE(store.PrepareInput(a, other_conversation, ready->credential_ref,
+                                 "trigger-finance-audit",
+                                 R"({"scenario":"finance"})"));
+  EXPECT_FALSE(store.PrepareInput(a, "invalid", ready->credential_ref,
+                                  "trigger-finance-audit",
+                                  R"({"scenario":"finance"})"));
+  store.ClearConversation(a, conversation);
+  EXPECT_TRUE(store.PrepareInput(a, other_conversation, ready->credential_ref,
+                                 "trigger-finance-audit",
+                                 R"({"scenario":"finance"})"));
+  EXPECT_FALSE(store.Request(a, conversation, "arbitrary-skill"));
+  EXPECT_FALSE(store.PrepareInput(
+      a, conversation, ready->credential_ref, "trigger-finance-audit",
+      R"({"scenario":"finance","password":"override"})"));
+  EXPECT_FALSE(store.PrepareInput(
+      a, conversation, ready->credential_ref, "trigger-finance-audit",
+      R"({"scenario":"lastpay","cert_no":"000123"})"));
+  store.ClearOwner(&owner_a);
+  EXPECT_TRUE(input->revoked->load());
+  EXPECT_FALSE(store.PrepareInput(a, other_conversation, ready->credential_ref,
+                                  "trigger-finance-audit",
+                                  R"({"scenario":"finance"})"));
+  EXPECT_TRUE(store.Request(b, conversation, "trigger-finance-audit"));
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
+  const auto other_conversation =
+      base::Uuid::GenerateRandomV4().AsLowercaseString();
+  EXPECT_TRUE(store.Request(context, other_conversation,
+                            "trigger-finance-audit", true));
+  EXPECT_TRUE(input->revoked->load());
+  EXPECT_FALSE(store.PrepareInput(context, conversation, ready->credential_ref,
+                                  "trigger-finance-audit",
+                                  R"({"scenario":"finance"})"));
+  store.ClearOwner(&owner);
+  EXPECT_FALSE(store.Request(context, conversation, "trigger-finance-audit"));
+  EXPECT_NE(context, store.ContextForOwner(&owner));
+}
+TEST(TemporaryCredentialsTest, ReuseOnlyNeverCreatesOrReplacesAForm) {
+  TemporaryCredentials store;
+  int owner = 0;
+  const auto context = store.ContextForOwner(&owner);
+  const auto conversation = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  auto absent = store.Request(context, conversation, "trigger-finance-audit",
+                              false, true);
+  ASSERT_TRUE(absent);
+  EXPECT_EQ(absent->status, "expired");
+  EXPECT_TRUE(absent->request_id.empty());
+  EXPECT_FALSE(store.PendingForOwner(&owner, conversation));
+  auto pending = store.Request(context, conversation, "trigger-finance-audit");
+  ASSERT_TRUE(pending);
+  auto still_absent = store.Request(context, conversation,
+                                    "trigger-finance-audit", false, true);
+  ASSERT_TRUE(still_absent);
+  EXPECT_EQ(still_absent->status, "expired");
+  EXPECT_FALSE(store.Request(context, conversation, "trigger-finance-audit",
+                             true, true));
+  EXPECT_TRUE(store.Submit(&owner, pending->request_id, "account", "password"));
+}
+
+TEST(TemporaryCredentialsTest, ConcurrentFormsDoNotOverrideSubmittedSecrets) {
+  TemporaryCredentials store;
+  int owner = 0;
+  const auto context = store.ContextForOwner(&owner);
+  const auto first = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  const auto second = base::Uuid::GenerateRandomV4().AsLowercaseString();
+  auto a = store.Request(context, first, "trigger-finance-audit");
+  auto b = store.Request(context, second, "trigger-finance-audit");
+  ASSERT_TRUE(a);
+  ASSERT_TRUE(b);
+  EXPECT_NE(a->request_id, b->request_id);
+  ASSERT_TRUE(store.Submit(&owner, a->request_id, "account", "password"));
+  EXPECT_FALSE(store.Submit(&owner, b->request_id, "other", "other"));
+  EXPECT_FALSE(store.Status(context, b->request_id));
+  auto ready = store.Request(context, second, "trigger-finance-audit");
+  ASSERT_TRUE(ready);
+  EXPECT_EQ(ready->status, "ready");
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

-- 直接索引已经占用的调用，保留原 intent 作为预算账户的持久来源。
CREATE INDEX harness_tool_dispatch_budget_idx ON harness_tool_invocations (
  profile_id, json_extract(snapshot_json, '$.intent.context.budget.accountId')
) WHERE dispatch_claimed = 1;

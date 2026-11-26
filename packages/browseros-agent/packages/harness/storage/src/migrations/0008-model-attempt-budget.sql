-- 在途或用量未知时沿用原请求计量。旧记录的输入预留保留 NULL。
ALTER TABLE harness_model_attempts
  ADD COLUMN input_upper_bound_tokens INTEGER
  CHECK (input_upper_bound_tokens BETWEEN 0 AND 9007199254740991);
--> statement-breakpoint

CREATE INDEX harness_admission_budget_account_idx ON harness_admissions (
  profile_id,
  json_extract(admission_json, '$.context.budget.accountId')
);

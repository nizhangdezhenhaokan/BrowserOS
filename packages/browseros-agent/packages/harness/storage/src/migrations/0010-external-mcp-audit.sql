-- 备份引用原调用行的两个子表，外键在整个迁移期间保持开启。
CREATE TEMP TABLE saved_mcp_approvals AS SELECT * FROM harness_tool_approvals;
--> statement-breakpoint
CREATE TEMP TABLE saved_mcp_observations AS SELECT * FROM harness_tool_observations;
--> statement-breakpoint
DROP TABLE harness_tool_approvals;
--> statement-breakpoint
DROP TABLE harness_tool_observations;
--> statement-breakpoint
ALTER TABLE harness_tool_invocations RENAME TO old_tool_invocations;
--> statement-breakpoint
CREATE TABLE harness_tool_invocations (
  invocation_id TEXT NOT NULL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  thread_id TEXT,
  turn_id TEXT,
  subject_id TEXT NOT NULL,
  host_epoch TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_type(snapshot_json) = 'object'),
  dispatch_claimed INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_claimed IN (0, 1)),
  recovered_revision TEXT,
  source TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.origin.source')) STORED NOT NULL,
  client_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.origin.clientId')) STORED,
  audit_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.origin.auditId')) STORED,
  CHECK ((source IN ('model','tool-task') AND thread_id IS NOT NULL AND turn_id IS NOT NULL
          AND thread_id IS json_extract(snapshot_json, '$.origin.turn.threadId')
          AND turn_id IS json_extract(snapshot_json, '$.origin.turn.turnId')
          AND client_id IS NULL AND audit_id IS NULL)
      OR (source = 'external-mcp' AND thread_id IS NULL AND turn_id IS NULL
          AND json_type(snapshot_json, '$.origin.clientId') IS 'text' AND length(client_id) > 0
          AND json_type(snapshot_json, '$.origin.auditId') IS 'text' AND length(audit_id) > 0
          AND json_type(snapshot_json, '$.origin.turn') IS NULL)),
  UNIQUE (profile_id, audit_id),
  FOREIGN KEY (profile_id,thread_id,turn_id) REFERENCES harness_turns(profile_id,thread_id,turn_id)
) STRICT;
--> statement-breakpoint
INSERT INTO harness_tool_invocations (invocation_id,profile_id,thread_id,turn_id,subject_id,host_epoch,snapshot_json,dispatch_claimed) SELECT * FROM old_tool_invocations;
--> statement-breakpoint
DROP TABLE old_tool_invocations;
--> statement-breakpoint
-- 一个调用只关联一次审批。消费 ID 全库唯一，批准与消费分别留存。
CREATE TABLE harness_tool_approvals (
  approval_id TEXT NOT NULL PRIMARY KEY,
  invocation_id TEXT NOT NULL UNIQUE REFERENCES harness_tool_invocations (invocation_id),
  item_id TEXT NOT NULL,
  requested_seq INTEGER NOT NULL CHECK (requested_seq > 0),
  intent_revision TEXT NOT NULL,
  request_json TEXT NOT NULL CHECK (json_type(request_json) = 'object'),
  decision_json TEXT CHECK (decision_json IS NULL OR json_type(decision_json) = 'object'),
  closed TEXT CHECK (closed IS NULL OR (closed IN ('expired', 'cancelled') AND decision_json IS NULL)),
  consumption_id TEXT UNIQUE,
  consumed_at INTEGER,
  CHECK ((consumption_id IS NULL) = (consumed_at IS NULL)),
  CHECK (consumption_id IS NULL OR (decision_json IS NOT NULL
    AND json_extract(decision_json, '$.decision') = 'approve_once'))
) STRICT;
--> statement-breakpoint
-- 独立保存旧版本的效果证据，后续推进快照时仍可按原版本读取。
CREATE TABLE harness_tool_observations (
  invocation_id TEXT NOT NULL REFERENCES harness_tool_invocations (invocation_id),
  revision TEXT NOT NULL,
  observation_json TEXT NOT NULL CHECK (json_type(observation_json) = 'object'),
  PRIMARY KEY (invocation_id, revision)
) STRICT;
--> statement-breakpoint
INSERT INTO harness_tool_approvals SELECT * FROM saved_mcp_approvals;
--> statement-breakpoint
INSERT INTO harness_tool_observations SELECT * FROM saved_mcp_observations;
--> statement-breakpoint
DROP TABLE saved_mcp_observations;
--> statement-breakpoint
DROP TABLE saved_mcp_approvals;
--> statement-breakpoint
-- 直接索引已经占用的调用，保留原 intent 作为预算账户的持久来源。
CREATE INDEX harness_tool_dispatch_budget_idx ON harness_tool_invocations (
  profile_id, json_extract(snapshot_json, '$.intent.context.budget.accountId')
) WHERE dispatch_claimed = 1;
--> statement-breakpoint
-- 历史只读取实际由模型提出的工具调用，沿用调用账本中的完整反馈。
CREATE INDEX harness_model_tools_history_idx
  ON harness_tool_invocations (profile_id, thread_id, subject_id, invocation_id)
  WHERE json_extract(snapshot_json, '$.origin.source') = 'model';
--> statement-breakpoint
-- Host 接管只查尚未结算的独立调用。
CREATE INDEX harness_external_recovery_idx ON harness_tool_invocations(host_epoch)
  WHERE source = 'external-mcp' AND json_extract(snapshot_json,'$.status') IN ('prepared','authorized','dispatched');

-- 先占用再进入执行边界。占用留在原记录上供崩溃后核对。
ALTER TABLE harness_tool_invocations
  ADD COLUMN dispatch_claimed INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_claimed IN (0, 1));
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

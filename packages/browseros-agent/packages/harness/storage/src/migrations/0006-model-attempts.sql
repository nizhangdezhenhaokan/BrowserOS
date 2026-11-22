-- 私有模型请求在生成前提交，结算原子保存规范输出和累计用量。
CREATE TABLE harness_model_attempts (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  model_request_id TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 9007199254740991),
  subject_id TEXT NOT NULL,
  host_epoch TEXT NOT NULL,
  agent_instance_id TEXT NOT NULL,
  recorded_at INTEGER NOT NULL CHECK (recorded_at BETWEEN 0 AND 9007199254740991),
  request_json TEXT NOT NULL CHECK (json_type(request_json) = 'object'),
  settlement_json TEXT CHECK (settlement_json IS NULL OR json_type(settlement_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id, turn_id, model_request_id, attempt),
  FOREIGN KEY (profile_id, thread_id, turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id)
) STRICT;
--> statement-breakpoint

CREATE INDEX harness_model_attempts_history_idx
  ON harness_model_attempts (profile_id, thread_id, subject_id, turn_id, model_request_id, attempt);
--> statement-breakpoint

-- 历史只读取实际由模型提出的工具调用，沿用调用账本中的完整反馈。
CREATE INDEX harness_model_tools_history_idx
  ON harness_tool_invocations (profile_id, thread_id, subject_id, invocation_id)
  WHERE json_extract(snapshot_json, '$.origin.source') = 'model';

-- 固定首次占用的授权快照版本。升级前的旧占用不能用于新委派。
ALTER TABLE harness_tool_invocations ADD COLUMN claimed_revision TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX harness_tool_parent_execution_idx
  ON harness_tool_invocations (profile_id, thread_id, turn_id, invocation_id);
--> statement-breakpoint
-- 预算预留随父子边提交，额度来自子接纳记录。子终态释放未用预留。
CREATE TABLE harness_delegations (
  profile_id TEXT NOT NULL,
  delegation_id TEXT NOT NULL,
  parent_thread_id TEXT NOT NULL,
  parent_turn_id TEXT NOT NULL,
  parent_item_id TEXT NOT NULL,
  parent_invocation_id TEXT NOT NULL,
  child_thread_id TEXT NOT NULL,
  child_turn_id TEXT NOT NULL,
  child_request_id TEXT NOT NULL,
  parent_seq INTEGER NOT NULL CHECK (parent_seq > 0),
  record_json TEXT NOT NULL CHECK (json_type(record_json) = 'object'),
  PRIMARY KEY (profile_id, parent_invocation_id),
  UNIQUE (profile_id, delegation_id),
  UNIQUE (profile_id, child_thread_id, child_turn_id),
  CHECK (parent_thread_id <> child_thread_id AND parent_turn_id <> child_turn_id),
  FOREIGN KEY (profile_id, parent_thread_id, parent_turn_id, parent_invocation_id)
    REFERENCES harness_tool_invocations (profile_id, thread_id, turn_id, invocation_id),
  FOREIGN KEY (profile_id, parent_thread_id, parent_item_id)
    REFERENCES harness_items (profile_id, thread_id, item_id),
  FOREIGN KEY (profile_id, parent_thread_id, parent_seq)
    REFERENCES harness_events (profile_id, thread_id, seq),
  FOREIGN KEY (profile_id, child_thread_id, child_turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, child_thread_id, child_request_id)
    REFERENCES harness_admissions (profile_id, thread_id, client_request_id)
) STRICT;
--> statement-breakpoint
CREATE INDEX harness_delegations_parent_idx
  ON harness_delegations (profile_id, parent_thread_id, parent_turn_id);

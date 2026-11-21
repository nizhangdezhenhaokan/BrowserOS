-- 私有准备快照按真实调用 ID 去重，复合外键约束所属 Turn。
CREATE TABLE harness_tool_invocations (
  invocation_id TEXT NOT NULL PRIMARY KEY,
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  host_epoch TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_type(snapshot_json) = 'object'),
  FOREIGN KEY (profile_id, thread_id, turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id)
) STRICT;

-- 私有任务绑定只关联实际取得派发占用的 Tool Executor 调用。
CREATE TABLE harness_expert_tasks (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  invocation_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  binding_json TEXT NOT NULL CHECK (json_type(binding_json) = 'object'),
  PRIMARY KEY (profile_id, subject_id, thread_id, task_id),
  UNIQUE (profile_id, invocation_id),
  FOREIGN KEY (profile_id, thread_id, turn_id, invocation_id)
    REFERENCES harness_tool_invocations (profile_id, thread_id, turn_id, invocation_id)
) STRICT;

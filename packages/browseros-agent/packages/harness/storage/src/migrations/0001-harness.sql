-- Thread 公共投影及列表索引。through_seq 为投影水位，事件头由事件表单独确定。
CREATE TABLE harness_threads (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
  origin_kind TEXT NOT NULL CHECK (origin_kind IN ('root', 'delegation')),
  updated_at INTEGER NOT NULL CHECK (updated_at BETWEEN 0 AND 9007199254740991),
  through_seq INTEGER NOT NULL CHECK (through_seq BETWEEN 0 AND 9007199254740991),
  active_turn_id TEXT CHECK (active_turn_id IS NULL OR through_seq > 0),
  thread_json TEXT NOT NULL CHECK (json_type(thread_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id),
  FOREIGN KEY (profile_id, thread_id, active_turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint

CREATE INDEX harness_threads_list
  ON harness_threads (profile_id, archived, updated_at DESC, thread_id);
--> statement-breakpoint

-- 每条事实的位置在 Thread 内唯一，事件身份在整个库内唯一。
CREATE TABLE harness_events (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  event_id TEXT NOT NULL UNIQUE,
  schema_version INTEGER NOT NULL CHECK (schema_version BETWEEN 1 AND 9007199254740991),
  event_json TEXT NOT NULL CHECK (json_type(event_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id, seq),
  FOREIGN KEY (profile_id, thread_id) REFERENCES harness_threads (profile_id, thread_id)
) STRICT;
--> statement-breakpoint

-- 状态列用于比较更新。部分索引将 created 到 cancelling 都计入活跃槽位。
CREATE TABLE harness_turns (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  accepted_seq INTEGER NOT NULL CHECK (accepted_seq BETWEEN 1 AND 9007199254740991),
  status TEXT NOT NULL CHECK (status IN (
    'created', 'running', 'waiting_approval', 'waiting_remote', 'cancelling',
    'completed', 'failed', 'cancelled', 'interrupted'
  )),
  turn_json TEXT NOT NULL CHECK (json_type(turn_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id, turn_id),
  UNIQUE (profile_id, thread_id, client_request_id),
  UNIQUE (profile_id, thread_id, accepted_seq),
  FOREIGN KEY (profile_id, thread_id, accepted_seq)
    REFERENCES harness_events (profile_id, thread_id, seq)
) STRICT;
--> statement-breakpoint

CREATE UNIQUE INDEX harness_turns_one_active ON harness_turns (profile_id, thread_id)
  WHERE status IN ('created', 'running', 'waiting_approval', 'waiting_remote', 'cancelling');
--> statement-breakpoint

-- 当前 Item 可定位其创建事实与最近事实，历史版本仍由事件重建。
CREATE TABLE harness_items (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  turn_id TEXT,
  created_seq INTEGER NOT NULL CHECK (created_seq BETWEEN 1 AND 9007199254740991),
  last_seq INTEGER NOT NULL CHECK (last_seq BETWEEN created_seq AND 9007199254740991),
  item_json TEXT NOT NULL CHECK (json_type(item_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id, item_id),
  UNIQUE (profile_id, thread_id, created_seq),
  FOREIGN KEY (profile_id, thread_id, turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, thread_id, created_seq)
    REFERENCES harness_events (profile_id, thread_id, seq),
  FOREIGN KEY (profile_id, thread_id, last_seq)
    REFERENCES harness_events (profile_id, thread_id, seq)
) STRICT;
--> statement-breakpoint

-- 每个已接纳请求最多一条记录，业务内容由 PersistedTurnAdmission 定义。
CREATE TABLE harness_admissions (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL,
  admission_json TEXT NOT NULL CHECK (json_type(admission_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id, client_request_id),
  FOREIGN KEY (profile_id, thread_id, client_request_id)
    REFERENCES harness_turns (profile_id, thread_id, client_request_id)
) STRICT;
--> statement-breakpoint

-- 复合主键支持按投影版本查找给定事件边界前的最近检查点。
CREATE TABLE harness_checkpoints (
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  projector_version INTEGER NOT NULL CHECK (projector_version BETWEEN 1 AND 9007199254740991),
  through_seq INTEGER NOT NULL CHECK (through_seq BETWEEN 1 AND 9007199254740991),
  checkpoint_json TEXT NOT NULL CHECK (json_type(checkpoint_json) = 'object'),
  PRIMARY KEY (profile_id, thread_id, projector_version, through_seq),
  FOREIGN KEY (profile_id, thread_id, through_seq)
    REFERENCES harness_events (profile_id, thread_id, seq)
) STRICT;

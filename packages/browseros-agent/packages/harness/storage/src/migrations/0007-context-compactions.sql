-- 私有检查点按授权主体隔离，保留完整来源和可重放的写入顺序。
CREATE TABLE harness_context_compactions (
  ordinal INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  compaction_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  source_through_seq INTEGER NOT NULL CHECK (source_through_seq BETWEEN 1 AND 9007199254740991),
  source_projector_version INTEGER NOT NULL CHECK (source_projector_version BETWEEN 1 AND 9007199254740991),
  source_revision TEXT NOT NULL,
  checkpoint_json TEXT NOT NULL CHECK (json_type(checkpoint_json) = 'object'),
  UNIQUE (profile_id, thread_id, subject_id, compaction_id),
  UNIQUE (profile_id, thread_id, subject_id, source_projector_version, source_revision),
  FOREIGN KEY (profile_id, thread_id, source_through_seq)
    REFERENCES harness_events (profile_id, thread_id, seq)
) STRICT;
--> statement-breakpoint

CREATE INDEX harness_context_compactions_history_idx
  ON harness_context_compactions (profile_id, thread_id, subject_id, ordinal);

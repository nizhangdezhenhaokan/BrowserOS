-- Goal 的当前版本与独立领域事件在同一事务建立。
CREATE TABLE harness_goals (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_request_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  job_seq INTEGER NOT NULL CHECK (job_seq BETWEEN 1 AND 9007199254740991),
  turn_id TEXT,
  item_id TEXT,
  item_seq INTEGER,
  request_json TEXT NOT NULL CHECK (json_type(request_json) = 'object'),
  snapshot_json TEXT NOT NULL CHECK (json_type(snapshot_json) = 'object'),
  CHECK ((item_id IS NULL) = (item_seq IS NULL) AND (item_id IS NULL OR turn_id IS NOT NULL)),
  PRIMARY KEY (profile_id, goal_id),
  UNIQUE (profile_id, request_id),
  UNIQUE (profile_id, job_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, job_id, job_request_id)
    REFERENCES harness_jobs (profile_id, subject_id, thread_id, job_id, job_request_id),
  FOREIGN KEY (profile_id, job_id, job_seq)
    REFERENCES harness_job_events (profile_id, job_id, seq),
  FOREIGN KEY (profile_id, thread_id, turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, thread_id, item_seq)
    REFERENCES harness_events (profile_id, thread_id, seq),
  FOREIGN KEY (profile_id, goal_id, revision)
    REFERENCES harness_goal_events (profile_id, goal_id, seq) DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint
CREATE TABLE harness_goal_events (
  profile_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  event_id TEXT NOT NULL UNIQUE,
  event_json TEXT NOT NULL CHECK (json_type(event_json) = 'object'),
  PRIMARY KEY (profile_id, goal_id, seq),
  FOREIGN KEY (profile_id, goal_id) REFERENCES harness_goals (profile_id, goal_id)
) STRICT;

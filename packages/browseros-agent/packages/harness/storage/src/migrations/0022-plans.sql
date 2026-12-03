-- 内容版本独立于事件水位，确认固定一个 Workflow 运行。
CREATE TABLE harness_plans (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  seq INTEGER NOT NULL CHECK (seq BETWEEN revision AND 9007199254740991),
  status TEXT NOT NULL CHECK (status IN ('draft', 'submitted', 'cancelled')),
  confirmation_id TEXT,
  workflow_run_id TEXT,
  original_json TEXT NOT NULL CHECK (json_type(original_json) = 'object'),
  state_json TEXT NOT NULL CHECK (json_type(state_json) = 'object'),
  CHECK ((status = 'submitted') = (confirmation_id IS NOT NULL)
     AND (status = 'submitted') = (workflow_run_id IS NOT NULL)),
  PRIMARY KEY (profile_id, plan_id),
  UNIQUE (profile_id, request_id),
  UNIQUE (profile_id, confirmation_id),
  UNIQUE (profile_id, workflow_run_id),
  FOREIGN KEY (profile_id, thread_id) REFERENCES harness_threads (profile_id, thread_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, workflow_run_id)
    REFERENCES harness_workflow_runs (profile_id, subject_id, thread_id, run_id),
  FOREIGN KEY (profile_id, plan_id, seq)
    REFERENCES harness_plan_events (profile_id, plan_id, seq) DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint
CREATE TABLE harness_plan_events (
  profile_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  event_id TEXT NOT NULL UNIQUE,
  event_json TEXT NOT NULL CHECK (json_type(event_json) = 'object'),
  PRIMARY KEY (profile_id, plan_id, seq),
  FOREIGN KEY (profile_id, plan_id) REFERENCES harness_plans (profile_id, plan_id)
) STRICT;

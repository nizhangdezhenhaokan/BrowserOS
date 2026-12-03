ALTER TABLE harness_workflow_runs RENAME TO harness_workflow_runs_v19;
--> statement-breakpoint
ALTER TABLE harness_workflow_nodes RENAME TO harness_workflow_nodes_v19;
--> statement-breakpoint
ALTER TABLE harness_jobs RENAME TO harness_jobs_v19;
--> statement-breakpoint
ALTER TABLE harness_job_events RENAME TO harness_job_events_v19;
--> statement-breakpoint

CREATE TABLE harness_jobs (
  ordinal INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_request_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('agent', 'workflow')),
  turn_request_id TEXT,
  workflow_run_id TEXT,
  turn_id TEXT,
  request_json TEXT NOT NULL CHECK (json_type(request_json) = 'object'),
  priority INTEGER NOT NULL CHECK (priority BETWEEN 0 AND 100),
  status TEXT NOT NULL CHECK (status IN (
    'queued', 'claimed', 'running', 'cancelling',
    'completed', 'failed', 'cancelled', 'interrupted'
  )),
  claim_token TEXT,
  eligible_at INTEGER NOT NULL,
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  failure_code TEXT,
  CHECK (
    (kind = 'agent' AND turn_request_id IS NOT NULL AND workflow_run_id IS NULL
      AND ((status IN ('claimed', 'running', 'cancelling')) = (claim_token IS NOT NULL))
      AND (status NOT IN ('running', 'cancelling', 'completed', 'interrupted') OR turn_id IS NOT NULL)
      AND (status NOT IN ('queued', 'claimed') OR turn_id IS NULL))
    OR (kind = 'workflow' AND turn_request_id IS NULL AND turn_id IS NULL
      AND ((status = 'claimed') = (claim_token IS NOT NULL))
      AND (status NOT IN ('running', 'cancelling', 'completed', 'interrupted') OR workflow_run_id IS NOT NULL)
      AND (status NOT IN ('queued', 'claimed') OR workflow_run_id IS NULL))
  ),
  UNIQUE (profile_id, workflow_run_id),
  UNIQUE (profile_id, subject_id, thread_id, job_id, job_request_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, workflow_run_id)
    REFERENCES harness_workflow_runs (profile_id, subject_id, thread_id, run_id) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (profile_id, job_id),
  UNIQUE (profile_id, job_request_id),
  UNIQUE (profile_id, thread_id, turn_request_id),
  UNIQUE (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, thread_id) REFERENCES harness_threads (profile_id, thread_id),
  FOREIGN KEY (profile_id, thread_id, turn_id) REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, job_id, seq) REFERENCES harness_job_events (profile_id, job_id, seq)
    DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint

CREATE TABLE harness_job_events (
  profile_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  event_id TEXT NOT NULL UNIQUE,
  event_json TEXT NOT NULL CHECK (json_type(event_json) = 'object'),
  PRIMARY KEY (profile_id, job_id, seq),
  FOREIGN KEY (profile_id, job_id) REFERENCES harness_jobs (profile_id, job_id)
) STRICT;
--> statement-breakpoint

CREATE TABLE harness_workflow_runs (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  node_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
  PRIMARY KEY (profile_id, run_id),
  UNIQUE (profile_id, request_id),
  UNIQUE (profile_id, subject_id, thread_id, run_id),
  FOREIGN KEY (profile_id, thread_id) REFERENCES harness_threads (profile_id, thread_id),
  FOREIGN KEY (profile_id, subject_id, workflow_id, revision)
    REFERENCES harness_workflow_definitions (profile_id, subject_id, workflow_id, revision),
  FOREIGN KEY (profile_id, run_id, node_id)
    REFERENCES harness_workflow_nodes (profile_id, run_id, node_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint

CREATE TABLE harness_workflow_nodes (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position IN (0, 1)),
  job_thread_id TEXT,
  job_id TEXT,
  job_request_id TEXT,
  kind TEXT NOT NULL DEFAULT 'agent' CHECK (kind IN ('agent', 'tool-task')),
  tool_thread_id TEXT,
  turn_id TEXT,
  turn_request_id TEXT,
  failure_code TEXT,
  condition_result TEXT CHECK (condition_result IN ('matched', 'not_matched')),
  source_job_seq INTEGER CHECK (source_job_seq BETWEEN 1 AND 9007199254740991),
  source_turn_id TEXT,
  source_item_id TEXT,
  source_item_seq INTEGER CHECK (source_item_seq BETWEEN 1 AND 9007199254740991),
  source_invocation_id TEXT,
  source_invocation_revision TEXT,
  CHECK (
    (kind = 'agent' AND job_thread_id IS NOT NULL AND job_request_id IS NOT NULL AND tool_thread_id IS NULL AND turn_id IS NULL AND turn_request_id IS NULL
      AND (position = 1 OR (job_id IS NOT NULL AND job_thread_id = thread_id)))
    OR (kind = 'tool-task' AND job_thread_id IS NULL AND job_id IS NULL AND job_request_id IS NULL
      AND tool_thread_id IS NOT NULL AND turn_request_id IS NOT NULL
      AND ((position = 0 AND tool_thread_id = thread_id) OR
           (position = 1 AND tool_thread_id <> thread_id)))
  ),
  CHECK (failure_code IS NULL OR (position = 1 AND job_id IS NULL AND turn_id IS NULL)
     OR (kind = 'tool-task' AND position = 0 AND turn_id IS NULL)),
  CHECK (condition_result IS NULL OR (position = 1 AND kind = 'tool-task' AND failure_code IS NULL
    AND ((condition_result = 'matched' AND turn_id IS NOT NULL) OR
         (condition_result = 'not_matched' AND turn_id IS NULL)))),
  CHECK ((source_turn_id IS NOT NULL) = (position = 1 AND
    (job_id IS NOT NULL OR turn_id IS NOT NULL OR condition_result IS 'not_matched'))),
  CHECK ((source_turn_id IS NOT NULL) = (source_job_seq IS NOT NULL OR source_invocation_id IS NOT NULL)),
  CHECK ((source_invocation_id IS NULL) = (source_invocation_revision IS NULL)),
  CHECK (source_invocation_id IS NULL OR (kind = 'agent' AND position = 1 AND job_id IS NOT NULL AND source_job_seq IS NULL)),
  CHECK ((source_job_seq IS NULL) = (source_item_id IS NULL)
     AND (source_job_seq IS NULL) = (source_item_seq IS NULL)),
  PRIMARY KEY (profile_id, run_id, node_id),
  UNIQUE (profile_id, run_id, position),
  UNIQUE (profile_id, job_id),
  UNIQUE (profile_id, tool_thread_id, turn_id),
  UNIQUE (profile_id, tool_thread_id, turn_request_id),
  FOREIGN KEY (profile_id, tool_thread_id) REFERENCES harness_threads (profile_id, thread_id),
  FOREIGN KEY (profile_id, tool_thread_id, turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, run_id)
    REFERENCES harness_workflow_runs (profile_id, subject_id, thread_id, run_id),
  FOREIGN KEY (profile_id, job_thread_id) REFERENCES harness_threads (profile_id, thread_id),
  FOREIGN KEY (source_invocation_id) REFERENCES harness_tool_invocations (invocation_id),
  FOREIGN KEY (profile_id, subject_id, job_thread_id, job_id, job_request_id)
    REFERENCES harness_jobs (profile_id, subject_id, thread_id, job_id, job_request_id),
  FOREIGN KEY (profile_id, thread_id, source_turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, thread_id, source_item_id)
    REFERENCES harness_items (profile_id, thread_id, item_id),
  FOREIGN KEY (profile_id, thread_id, source_item_seq)
    REFERENCES harness_events (profile_id, thread_id, seq)
) STRICT;
--> statement-breakpoint

INSERT INTO harness_jobs
  (ordinal, profile_id, subject_id, job_id, job_request_id, thread_id, kind,
   turn_request_id, turn_id, request_json, priority, status, claim_token, eligible_at,
   seq, created_at, updated_at, failure_code)
SELECT ordinal, profile_id, subject_id, job_id, job_request_id, thread_id, 'agent',
       turn_request_id, turn_id, request_json, priority, status, claim_token, eligible_at,
       seq, created_at, updated_at, failure_code
FROM harness_jobs_v19;
--> statement-breakpoint
INSERT INTO harness_job_events SELECT * FROM harness_job_events_v19;
--> statement-breakpoint
INSERT INTO harness_workflow_runs SELECT * FROM harness_workflow_runs_v19;
--> statement-breakpoint
INSERT INTO harness_workflow_nodes SELECT * FROM harness_workflow_nodes_v19;
--> statement-breakpoint

DELETE FROM harness_workflow_nodes_v19;
--> statement-breakpoint
DELETE FROM harness_workflow_runs_v19;
--> statement-breakpoint
DELETE FROM harness_job_events_v19;
--> statement-breakpoint
DELETE FROM harness_jobs_v19;
--> statement-breakpoint
DROP TABLE harness_workflow_nodes_v19;
--> statement-breakpoint
DROP TABLE harness_workflow_runs_v19;
--> statement-breakpoint
DROP TABLE harness_job_events_v19;
--> statement-breakpoint
DROP TABLE harness_jobs_v19;
--> statement-breakpoint

CREATE UNIQUE INDEX harness_jobs_one_active ON harness_jobs ((1))
  WHERE claim_token IS NOT NULL;
--> statement-breakpoint

CREATE INDEX harness_jobs_queue ON harness_jobs (priority DESC, ordinal)
  WHERE status = 'queued';
--> statement-breakpoint

CREATE INDEX harness_jobs_profile_queue ON harness_jobs (profile_id)
  WHERE status IN ('queued', 'claimed');
--> statement-breakpoint
CREATE INDEX harness_workflow_waiting ON harness_workflow_nodes (profile_id, run_id)
  WHERE kind = 'agent' AND position = 1 AND job_id IS NULL AND failure_code IS NULL;
--> statement-breakpoint

CREATE INDEX harness_workflow_tool_pending ON harness_workflow_nodes (profile_id, run_id)
  WHERE kind = 'tool-task' AND failure_code IS NULL AND condition_result IS NOT 'not_matched';

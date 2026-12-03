ALTER TABLE harness_workflow_runs RENAME TO harness_workflow_runs_v14;
--> statement-breakpoint
ALTER TABLE harness_workflow_nodes RENAME TO harness_workflow_nodes_v14;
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
  job_id TEXT,
  job_request_id TEXT NOT NULL,
  failure_code TEXT,
  source_job_seq INTEGER CHECK (source_job_seq BETWEEN 1 AND 9007199254740991),
  source_turn_id TEXT,
  source_item_id TEXT,
  source_item_seq INTEGER CHECK (source_item_seq BETWEEN 1 AND 9007199254740991),
  CHECK (position = 1 OR job_id IS NOT NULL),
  CHECK (failure_code IS NULL OR (position = 1 AND job_id IS NULL)),
  CHECK ((source_job_seq IS NOT NULL) = (position = 1 AND job_id IS NOT NULL)),
  CHECK ((source_job_seq IS NULL) = (source_turn_id IS NULL)
     AND (source_job_seq IS NULL) = (source_item_id IS NULL)
     AND (source_job_seq IS NULL) = (source_item_seq IS NULL)),
  PRIMARY KEY (profile_id, run_id, node_id),
  UNIQUE (profile_id, run_id, position),
  UNIQUE (profile_id, job_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, run_id)
    REFERENCES harness_workflow_runs (profile_id, subject_id, thread_id, run_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, job_id, job_request_id)
    REFERENCES harness_jobs (profile_id, subject_id, thread_id, job_id, job_request_id),
  FOREIGN KEY (profile_id, thread_id, source_turn_id)
    REFERENCES harness_turns (profile_id, thread_id, turn_id),
  FOREIGN KEY (profile_id, thread_id, source_item_id)
    REFERENCES harness_items (profile_id, thread_id, item_id),
  FOREIGN KEY (profile_id, thread_id, source_item_seq)
    REFERENCES harness_events (profile_id, thread_id, seq)
) STRICT;
--> statement-breakpoint

INSERT INTO harness_workflow_runs
  (profile_id, subject_id, thread_id, run_id, request_id, workflow_id, revision, node_id, created_at)
SELECT profile_id, subject_id, thread_id, run_id, request_id, workflow_id, revision, node_id, created_at
FROM harness_workflow_runs_v14;
--> statement-breakpoint

INSERT INTO harness_workflow_nodes
  (profile_id, subject_id, thread_id, run_id, node_id, position, job_id, job_request_id)
SELECT profile_id, subject_id, thread_id, run_id, node_id, 0, job_id, job_request_id
FROM harness_workflow_nodes_v14;
--> statement-breakpoint

DELETE FROM harness_workflow_nodes_v14;
--> statement-breakpoint
DELETE FROM harness_workflow_runs_v14;
--> statement-breakpoint
DROP TABLE harness_workflow_nodes_v14;
--> statement-breakpoint
DROP TABLE harness_workflow_runs_v14;
--> statement-breakpoint

CREATE INDEX harness_workflow_waiting ON harness_workflow_nodes (profile_id, run_id)
  WHERE position = 1 AND job_id IS NULL AND failure_code IS NULL;

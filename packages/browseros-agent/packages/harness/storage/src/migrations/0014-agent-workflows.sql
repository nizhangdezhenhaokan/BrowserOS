CREATE TABLE harness_workflow_definitions (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  definition_json TEXT NOT NULL CHECK (json_type(definition_json) = 'object'),
  PRIMARY KEY (profile_id, subject_id, workflow_id, revision)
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
  PRIMARY KEY (profile_id, run_id),
  UNIQUE (profile_id, request_id),
  UNIQUE (profile_id, subject_id, thread_id, run_id, node_id),
  FOREIGN KEY (profile_id, thread_id) REFERENCES harness_threads (profile_id, thread_id),
  FOREIGN KEY (profile_id, subject_id, workflow_id, revision)
    REFERENCES harness_workflow_definitions (profile_id, subject_id, workflow_id, revision),
  FOREIGN KEY (profile_id, run_id, node_id)
    REFERENCES harness_workflow_nodes (profile_id, run_id, node_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint

CREATE UNIQUE INDEX harness_jobs_workflow_identity
  ON harness_jobs (profile_id, subject_id, thread_id, job_id, job_request_id);
--> statement-breakpoint

CREATE TABLE harness_workflow_nodes (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_request_id TEXT NOT NULL,
  PRIMARY KEY (profile_id, run_id, node_id),
  UNIQUE (profile_id, job_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, run_id, node_id)
    REFERENCES harness_workflow_runs (profile_id, subject_id, thread_id, run_id, node_id),
  FOREIGN KEY (profile_id, subject_id, thread_id, job_id, job_request_id)
    REFERENCES harness_jobs (profile_id, subject_id, thread_id, job_id, job_request_id)
) STRICT;

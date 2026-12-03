CREATE TABLE harness_jobs (
  ordinal INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  job_request_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_request_id TEXT NOT NULL,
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
  CHECK ((status IN ('claimed', 'running', 'cancelling')) = (claim_token IS NOT NULL)),
  CHECK (status NOT IN ('running', 'cancelling', 'completed', 'interrupted') OR turn_id IS NOT NULL),
  CHECK (status NOT IN ('queued', 'claimed') OR turn_id IS NULL),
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

CREATE UNIQUE INDEX harness_jobs_one_active ON harness_jobs ((1))
  WHERE status IN ('claimed', 'running', 'cancelling');
--> statement-breakpoint

CREATE INDEX harness_jobs_queue ON harness_jobs (priority DESC, ordinal)
  WHERE status = 'queued';
--> statement-breakpoint

CREATE INDEX harness_jobs_profile_queue ON harness_jobs (profile_id)
  WHERE status IN ('queued', 'claimed');

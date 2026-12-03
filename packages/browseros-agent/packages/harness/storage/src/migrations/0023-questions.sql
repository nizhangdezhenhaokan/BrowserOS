-- 问答水位和原工具调用在同一授权范围内定位。
CREATE TABLE harness_questions (
  profile_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  invocation_id TEXT NOT NULL,
  host_epoch TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'expired', 'cancelled', 'interrupted')),
  revision INTEGER NOT NULL CHECK ((status = 'pending' AND revision = 1) OR (status <> 'pending' AND revision = 2)),
  binding_json TEXT NOT NULL CHECK (json_type(binding_json) = 'object'),
  PRIMARY KEY (profile_id, question_id),
  UNIQUE (profile_id, invocation_id),
  FOREIGN KEY (profile_id, thread_id, turn_id, invocation_id)
    REFERENCES harness_tool_invocations (profile_id, thread_id, turn_id, invocation_id),
  FOREIGN KEY (profile_id, question_id, revision)
    REFERENCES harness_question_events (profile_id, question_id, seq) DEFERRABLE INITIALLY DEFERRED
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX harness_questions_pending_turn ON harness_questions (profile_id, thread_id, turn_id)
  WHERE status = 'pending';
--> statement-breakpoint
CREATE TABLE harness_question_events (
  profile_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq IN (1, 2)),
  event_id TEXT NOT NULL UNIQUE,
  event_json TEXT NOT NULL CHECK (json_type(event_json) = 'object'),
  PRIMARY KEY (profile_id, question_id, seq),
  FOREIGN KEY (profile_id, question_id) REFERENCES harness_questions (profile_id, question_id)
) STRICT;

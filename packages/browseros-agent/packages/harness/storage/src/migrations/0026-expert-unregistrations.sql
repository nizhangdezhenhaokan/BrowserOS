-- 每次移除归档原注册与本次回执。活动表继续只保存当前一代，可重新注册同一配置。
CREATE TABLE harness_expert_unregistrations (
  profile_id TEXT NOT NULL CHECK (length(profile_id) > 0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) > 0),
  expert_id TEXT NOT NULL CHECK (length(expert_id) BETWEEN 1 AND 64 AND expert_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  config_revision TEXT NOT NULL CHECK (length(config_revision) BETWEEN 1 AND 128 AND config_revision NOT GLOB '*[^A-Za-z0-9_.-]*'),
  config_digest TEXT NOT NULL CHECK (length(config_digest) = 64 AND config_digest NOT GLOB '*[^a-f0-9]*'),
  request_id TEXT NOT NULL CHECK (length(request_id) = 36),
  previous_discovery_id TEXT NOT NULL CHECK (length(previous_discovery_id) = 36),
  discovery_id TEXT NOT NULL CHECK (length(discovery_id) = 36 AND discovery_id <> previous_discovery_id),
  expected_revision INTEGER NOT NULL CHECK (expected_revision BETWEEN 0 AND 9007199254740991),
  removal_request_id TEXT NOT NULL CHECK (length(removal_request_id) = 36),
  removal_previous_id TEXT NOT NULL CHECK (length(removal_previous_id) = 36),
  removal_discovery_id TEXT NOT NULL CHECK (
    length(removal_discovery_id) = 36 AND removal_discovery_id <> removal_previous_id AND removal_discovery_id <> discovery_id
  ),
  PRIMARY KEY (profile_id, subject_id, removal_request_id),
  UNIQUE (profile_id, subject_id, removal_previous_id),
  UNIQUE (profile_id, subject_id, request_id),
  UNIQUE (profile_id, subject_id, previous_discovery_id),
  UNIQUE (profile_id, subject_id, discovery_id)
) STRICT, WITHOUT ROWID;

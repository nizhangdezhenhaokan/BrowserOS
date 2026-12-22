-- 原注册与历次换版均不可覆盖。按注册身份顺序恢复，移除和重新注册不能继承旧链。
CREATE TABLE harness_expert_config_changes (
  change_seq INTEGER PRIMARY KEY,
  profile_id TEXT NOT NULL CHECK (length(profile_id) > 0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) > 0),
  expert_id TEXT NOT NULL CHECK (length(expert_id) BETWEEN 1 AND 64 AND expert_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  registration_id TEXT NOT NULL CHECK (length(registration_id) = 36),
  config_revision TEXT NOT NULL CHECK (length(config_revision) BETWEEN 1 AND 128 AND config_revision NOT GLOB '*[^A-Za-z0-9_.-]*'),
  config_digest TEXT NOT NULL CHECK (length(config_digest) = 64 AND config_digest NOT GLOB '*[^a-f0-9]*'),
  target_config_revision TEXT NOT NULL CHECK (length(target_config_revision) BETWEEN 1 AND 128 AND target_config_revision NOT GLOB '*[^A-Za-z0-9_.-]*' AND target_config_revision <> config_revision),
  target_digest TEXT NOT NULL CHECK (length(target_digest) = 64 AND target_digest NOT GLOB '*[^a-f0-9]*'),
  expected_revision INTEGER NOT NULL CHECK (expected_revision BETWEEN 0 AND 9007199254740991),
  request_id TEXT NOT NULL CHECK (length(request_id) = 36),
  previous_discovery_id TEXT NOT NULL CHECK (length(previous_discovery_id) = 36),
  discovery_id TEXT NOT NULL CHECK (length(discovery_id) = 36 AND discovery_id <> previous_discovery_id AND discovery_id <> registration_id),
  UNIQUE (profile_id, subject_id, request_id),
  UNIQUE (profile_id, subject_id, previous_discovery_id),
  UNIQUE (profile_id, subject_id, discovery_id),
  UNIQUE (profile_id, subject_id, registration_id, config_revision),
  UNIQUE (profile_id, subject_id, registration_id, target_config_revision)
) STRICT;

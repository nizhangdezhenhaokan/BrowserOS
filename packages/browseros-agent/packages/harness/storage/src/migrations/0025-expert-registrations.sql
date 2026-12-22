-- 注册只绑定原可信配置和提交回执。路由、原始 Card 及凭据留在启动边界。
CREATE TABLE harness_expert_registrations (
  profile_id TEXT NOT NULL CHECK (length(profile_id) > 0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) > 0),
  expert_id TEXT NOT NULL CHECK (length(expert_id) BETWEEN 1 AND 64 AND expert_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  config_revision TEXT NOT NULL CHECK (length(config_revision) BETWEEN 1 AND 128 AND config_revision NOT GLOB '*[^A-Za-z0-9_.-]*'),
  config_digest TEXT NOT NULL CHECK (length(config_digest) = 64 AND config_digest NOT GLOB '*[^a-f0-9]*'),
  request_id TEXT NOT NULL CHECK (length(request_id) = 36),
  previous_discovery_id TEXT NOT NULL CHECK (length(previous_discovery_id) = 36),
  discovery_id TEXT NOT NULL CHECK (length(discovery_id) = 36 AND discovery_id <> previous_discovery_id),
  PRIMARY KEY (profile_id, subject_id, expert_id, config_revision),
  UNIQUE (profile_id, subject_id, request_id),
  UNIQUE (profile_id, subject_id, previous_discovery_id)
) STRICT, WITHOUT ROWID;

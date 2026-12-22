-- 默认启用不落行。只保存原可信配置的启停状态，不存路由、Card 或凭据。
CREATE TABLE harness_expert_settings (
  profile_id TEXT NOT NULL CHECK (length(profile_id) > 0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) > 0),
  expert_id TEXT NOT NULL CHECK (length(expert_id) BETWEEN 1 AND 64 AND expert_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  config_revision TEXT NOT NULL CHECK (length(config_revision) BETWEEN 1 AND 128 AND config_revision NOT GLOB '*[^A-Za-z0-9_.-]*'),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  PRIMARY KEY (profile_id, subject_id, expert_id, config_revision)
) STRICT, WITHOUT ROWID;

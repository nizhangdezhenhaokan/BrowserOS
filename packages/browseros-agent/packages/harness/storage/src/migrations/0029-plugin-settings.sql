-- 追加式回执同时作为设置事实。每个配置只接受下一个修订，原请求键跨配置唯一。
CREATE TABLE harness_plugin_settings (
  profile_id TEXT NOT NULL CHECK (length(profile_id) > 0),
  subject_id TEXT NOT NULL CHECK (length(subject_id) > 0),
  config_revision TEXT NOT NULL CHECK (length(config_revision) = 64),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  setting_key TEXT NOT NULL CHECK (length(setting_key) BETWEEN 1 AND 256),
  request_id TEXT NOT NULL CHECK (length(request_id) = 36),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  command TEXT NOT NULL CHECK (length(command) BETWEEN 1 AND 2048 AND json_valid(command)),
  PRIMARY KEY (profile_id, subject_id, config_revision, revision),
  UNIQUE (profile_id, subject_id, request_id)
) STRICT, WITHOUT ROWID;

--> statement-breakpoint
CREATE INDEX harness_plugin_setting_latest ON harness_plugin_settings
  (profile_id, subject_id, config_revision, setting_key, revision DESC);

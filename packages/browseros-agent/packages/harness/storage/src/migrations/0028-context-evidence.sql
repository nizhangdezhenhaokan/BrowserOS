-- 仅后续普通模型组装保存脱敏统计。旧记录不使用私有请求或当前配置回填。
ALTER TABLE harness_model_attempts ADD COLUMN context_evidence_json TEXT
  CHECK (context_evidence_json IS NULL OR json_type(context_evidence_json) = 'object');

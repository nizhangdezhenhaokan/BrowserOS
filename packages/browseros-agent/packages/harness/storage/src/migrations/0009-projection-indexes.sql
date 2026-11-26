-- 按目标 Turn 取有序 Item，跨 Turn 的领域身份唯一性由同事务索引守护。
CREATE INDEX harness_items_turn_position ON harness_items(profile_id, thread_id, turn_id, created_seq);
--> statement-breakpoint
CREATE UNIQUE INDEX harness_items_tool_identity
  ON harness_items(profile_id, thread_id, json_extract(item_json, '$.payload.invocationId'))
  WHERE json_extract(item_json, '$.payload.type') = 'tool_call';
--> statement-breakpoint
CREATE UNIQUE INDEX harness_items_approval_identity
  ON harness_items(profile_id, thread_id, json_extract(item_json, '$.payload.request.approvalId'))
  WHERE json_extract(item_json, '$.payload.type') = 'approval';
--> statement-breakpoint
-- 旧版本每笔提交的完整快照可由事件重建。按原范围和版本留下最近三份。
DELETE FROM harness_checkpoints
WHERE (profile_id, thread_id, projector_version, through_seq) IN (
  SELECT profile_id, thread_id, projector_version, through_seq FROM (
    SELECT profile_id, thread_id, projector_version, through_seq,
      row_number() OVER (PARTITION BY profile_id, thread_id, projector_version ORDER BY through_seq DESC) AS position
    FROM harness_checkpoints
  ) WHERE position > 3
);

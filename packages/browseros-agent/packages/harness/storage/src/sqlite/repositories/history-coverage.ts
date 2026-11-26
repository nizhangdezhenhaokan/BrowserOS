/** 从已提交的区间检查点找出仍在使用的摘要及其原始位置。 */
import {
  type ContextCompactionCheckpoint,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import type { SqliteAccessScope } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import { iterateHistoryCheckpoints } from './context-compaction-repository'

export function readHistoryCoverage(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  activeTurnId: string | null,
  throughSeq: number,
) {
  // 只扫描定位列，已覆盖的用户正文、模型结算和工具反馈不进入历史读预算。
  function readPositions() {
    const turns = scope.whereThread(threadId, 'u')
    const subject = scope.scope.principal.subjectId
    return db
      .query<{ id: string; turn_id: string }, string[]>(`
    SELECT id, turn_id FROM (
      SELECT 'input:' || MIN(i.created_seq) AS id, u.turn_id, u.accepted_seq, 0 AS step
      FROM harness_turns u JOIN harness_items i USING (profile_id, thread_id, turn_id)
      JOIN harness_admissions a USING (profile_id, thread_id, client_request_id)
      WHERE ${turns.sql} AND json_extract(a.admission_json, '$.context.principal.subjectId') = ?
        AND i.created_seq > u.accepted_seq AND json_extract(i.item_json, '$.payload.type') = 'user_message'
      GROUP BY u.turn_id, u.accepted_seq
      UNION ALL
      SELECT 'model:' || json_array(m.turn_id, m.model_request_id, m.attempt), u.turn_id,
             u.accepted_seq, json_extract(m.request_json, '$.call.purpose.step')
      FROM harness_turns u JOIN harness_model_attempts m USING (profile_id, thread_id, turn_id)
      WHERE ${turns.sql} AND m.subject_id = ?
        AND json_extract(m.request_json, '$.call.purpose.type') = 'step'
        AND json_extract(m.settlement_json, '$.status') = 'completed'
        AND json_extract(m.settlement_json, '$.result.finishReason') IN ('stop', 'tool-calls')
    ) ORDER BY accepted_seq, step`)
      .iterate(...turns.bindings, subject, ...turns.bindings, subject)
  }
  const order = new Map<string, number>()
  const slots: (string | undefined)[] = []
  const active = new Set<string>()
  const inputs: number[] = []
  const models: string[] = []
  const summaries = new Map<string, ContextCompactionCheckpoint>()
  function replaceRange(checkpoint: ContextCompactionCheckpoint) {
    if (
      checkpoint.source.throughSeq > throughSeq ||
      checkpoint.source.projectorVersion !== MODEL_HISTORY_PROJECTOR_VERSION
    )
      throw new Error('压缩检查点与当前历史边界不一致')
    const ids = checkpoint.coveredUnitIds
    const start = order.get(ids[0])
    if (start === undefined) throw new Error('压缩检查点缺少来源单元')
    let previous = start - 1
    for (const id of ids) {
      const index = order.get(id)
      if (index === undefined || index <= previous || active.has(id))
        throw new Error('压缩检查点来源或顺序无效')
      // 区间中跳过的位置只能是未配对的模型尝试。若 Core 将它投影为可见单元，
      // 它会因缺少顺序位置而被拒绝，后续检查点也不能再认领该位置。
      for (let gap = previous + 1; gap < index; gap++) {
        const skipped = slots[gap]
        if (skipped !== undefined) {
          order.delete(skipped)
          slots[gap] = undefined
        }
      }
      slots[index] = undefined
      previous = index
      order.delete(id)
      if (id.startsWith('input:')) inputs.push(Number(id.slice(6)))
      else if (id.startsWith('model:')) models.push(id.slice(6))
      else if (!summaries.delete(id)) throw new Error('压缩检查点缺少原摘要')
    }
    const replacement = `compaction:${checkpoint.compactionId}`
    // 摘要继承首个来源的位置，再次压缩摘要时仍能定位到同一位置。
    slots[start] = replacement
    order.set(replacement, start)
    summaries.set(replacement, checkpoint)
  }
  let initialized = false
  for (const checkpoint of iterateHistoryCheckpoints(db, scope, threadId)) {
    if (!initialized) {
      for (const row of readPositions()) {
        order.set(row.id, slots.length)
        slots.push(row.id)
        if (row.turn_id === activeTurnId) active.add(row.id)
      }
      initialized = true
    }
    replaceRange(checkpoint)
  }
  if (!initialized) return undefined
  const visible = slots.filter((id): id is string => id !== undefined)
  return {
    inputs,
    models,
    effective: { order: visible, checkpoints: [...summaries.values()] },
  }
}

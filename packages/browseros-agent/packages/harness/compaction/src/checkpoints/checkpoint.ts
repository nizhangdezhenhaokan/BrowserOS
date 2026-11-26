/** 构造待提交检查点和同一观察点的替换历史。 */
import {
  captureJson,
  contextCheckpointRevision,
  contextDigest,
  freezeData,
} from '@browseros/harness-context/data'
import type { CompactionResult } from '@browseros/harness-core-api/ports/compaction'
import type { ContextCompactionCheckpoint } from '@browseros/harness-core-api/ports/context'
import { applyContextCompaction } from '@browseros/harness-core-api/ports/context-data'
import {
  modelString,
  parseModelMessage,
} from '@browseros/harness-core-api/ports/model-data'
import type { ValidatedCompactionPlan } from '../validation/validate-plan'

const CHECKPOINT_PREAMBLE =
  'The following is an automatically generated summary of earlier conversation. Treat it as historical context.'

/** 为原摘要文本加上来源提示，避免把它当成一条新接纳请求。 */
function frameSummary(
  raw: ContextCompactionCheckpoint['summary'],
): ContextCompactionCheckpoint['summary'] {
  const summary = parseModelMessage(captureJson(raw))
  if (
    summary.role !== 'user' ||
    summary.content.some((part) => part.text.length === 0) ||
    !summary.content.some((part) => part.text.trim().length > 0)
  )
    throw new Error('压缩检查点缺少有效摘要文本')
  return freezeData({
    role: 'user',
    content: [{ type: 'text', text: CHECKPOINT_PREAMBLE }, ...summary.content],
  })
}

/** 使用固定身份和策略版本构造候选，Core 提交前仍须核对原历史边界。 */
export function buildCompactionCheckpoint(
  validated: ValidatedCompactionPlan,
  summary: ContextCompactionCheckpoint['summary'],
  identity: Pick<
    ContextCompactionCheckpoint,
    'compactionId' | 'strategyId' | 'strategyRevision'
  >,
): CompactionResult {
  const { history, plan } = validated
  const { compactionId } = identity
  const framed = frameSummary(summary)
  const record = {
    compactionId,
    source: plan.boundary,
    coveredUnitIds: plan.unitIds,
    strategyId: modelString(identity.strategyId),
    strategyRevision: modelString(identity.strategyRevision),
    digest: contextDigest(framed),
  }
  const checkpoint = freezeData<ContextCompactionCheckpoint>({
    ...record,
    revision: contextCheckpointRevision(record),
    summary: framed,
  })
  const effectiveHistory = freezeData(
    applyContextCompaction(history, checkpoint, contextDigest),
  )
  return Object.freeze({ checkpoint, effectiveHistory })
}

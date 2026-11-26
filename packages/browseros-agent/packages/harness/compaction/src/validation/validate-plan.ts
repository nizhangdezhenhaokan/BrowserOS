/** 核对固定历史中的压缩候选，返回可交给摘要阶段的稳定区间。 */
import { isDeepStrictEqual } from 'node:util'
import { captureHistory } from '@browseros/harness-context/history'
import type {
  ContextCompactionPlan,
  ContextHistorySnapshot,
  ContextHistoryUnit,
} from '@browseros/harness-core-api/ports/context'
import { compactionRange } from '@browseros/harness-core-api/ports/context-data'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'

export interface ValidatedCompactionPlan {
  readonly plan: ContextCompactionPlan
  readonly history: ContextHistorySnapshot
  /** 覆盖区间在已捕获历史中的左闭右开位置。 */
  readonly startIndex: number
  readonly endIndex: number
  readonly units: readonly ContextHistoryUnit[]
}

export function validateCompactionPlan(
  plan: ContextCompactionPlan,
  history: ContextHistorySnapshot,
): ValidatedCompactionPlan {
  // 每个历史单元的提议和实际反馈已经成对，两侧切点均落在单元边界。
  const snapshot = captureHistory(history)
  if (!isDeepStrictEqual(plan.boundary, snapshot.boundary))
    throw new Error('压缩计划与原历史边界不一致')

  const targetInputTokens = modelCount(plan.targetInputTokens, 1)
  if (!Array.isArray(plan.unitIds) || plan.unitIds.length === 0)
    throw new Error('压缩计划缺少覆盖单元')
  const [firstId, ...remainingIds] = plan.unitIds
  const unitIds: ContextCompactionPlan['unitIds'] = [firstId, ...remainingIds]
  // 原历史单元身份唯一，逐位核对同时拒绝重复、跳过和乱序。
  const [startIndex, endIndex] = compactionRange(snapshot, unitIds)

  return Object.freeze({
    plan: Object.freeze({
      boundary: snapshot.boundary,
      unitIds: Object.freeze(unitIds),
      targetInputTokens,
    }),
    history: snapshot,
    startIndex,
    endIndex,
    units: Object.freeze(snapshot.units.slice(startIndex, endIndex)),
  })
}

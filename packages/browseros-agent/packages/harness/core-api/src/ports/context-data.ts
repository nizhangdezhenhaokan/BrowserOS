/** 压缩候选与持久重放共用的位置和替换规则。 */
import type {
  ContextCompactionCheckpoint,
  ContextHistorySnapshot,
  ContextHistoryUnit,
} from './context'
import { modelString } from './model-data'

/** 在原快照中定位完整且可压缩的连续单元。 */
export function compactionRange(
  history: ContextHistorySnapshot,
  unitIds: readonly [string, ...string[]],
): readonly [startIndex: number, endIndex: number] {
  if (unitIds.length === 0) throw new Error('压缩计划缺少覆盖单元')
  const start = history.units.findIndex((unit) => unit.unitId === unitIds[0])
  const end = start + unitIds.length
  if (start < 0 || end > history.units.length)
    throw new Error('压缩计划覆盖区间超出原历史')
  for (const [offset, id] of unitIds.entries()) {
    const unit = history.units[start + offset]
    if (unit?.unitId !== id) throw new Error('压缩计划覆盖单元必须按原顺序连续')
    if (unit.retention !== 'compactable' || id === history.activeInput?.unitId)
      throw new Error('压缩计划覆盖必须保留的历史单元')
  }
  return [start, end]
}

/** 核对检查点身份并生成替换单元 ID。 */
export function checkpointUnitId(
  history: ContextHistorySnapshot,
  compactionId: ContextCompactionCheckpoint['compactionId'],
): ContextHistoryUnit['unitId'] {
  const unitId = `compaction:${modelString(compactionId)}`
  if (
    history.units.some(
      (unit) =>
        unit.unitId === unitId ||
        unit.sources.some(
          (source) =>
            source.type === 'compaction' &&
            (source.checkpoint.compactionId === compactionId ||
              source.checkpoint.coveredUnitIds.includes(unitId)),
        ),
    )
  )
    throw new Error('压缩检查点身份与原历史冲突')
  return unitId
}

/** 摘要单元的消息、保留策略和来源用于预演与读取。 */
export function checkpointHistoryUnit(
  checkpoint: ContextCompactionCheckpoint,
): ContextHistoryUnit {
  return {
    unitId: `compaction:${checkpoint.compactionId}`,
    retention: 'compactable',
    sources: [{ type: 'compaction', checkpoint }],
    messages: [checkpoint.summary],
  }
}

/** 私有未成组记录与可见单元分别参与版本，预演和持久读取可用同一规则计量。 */
export function effectiveHistoryRevision(
  evidence: string,
  units: readonly ContextHistoryUnit[],
  digest: (value: unknown) => string,
) {
  return `${evidence}.${digest(units)}`
}

/** 应用已经确认来源的检查点，允许同一历史后续追加事实。 */
export function applyContextCompaction(
  history: ContextHistorySnapshot,
  checkpoint: ContextCompactionCheckpoint,
  digest: (value: unknown) => string,
): ContextHistorySnapshot {
  const { boundary } = history
  const { source } = checkpoint
  if (
    source.profileId !== boundary.profileId ||
    source.threadId !== boundary.threadId ||
    source.projectorVersion !== boundary.projectorVersion ||
    source.throughSeq > boundary.throughSeq
  )
    throw new Error('压缩检查点与当前历史边界不一致')
  const [start, end] = compactionRange(history, checkpoint.coveredUnitIds)
  checkpointUnitId(history, checkpoint.compactionId)
  const replacement = checkpointHistoryUnit(checkpoint)
  const units = [
    ...history.units.slice(0, start),
    replacement,
    ...history.units.slice(end),
  ]
  const evidence = boundary.revision.split('.', 1)[0] ?? boundary.revision
  return {
    boundary: {
      ...boundary,
      revision: effectiveHistoryRevision(evidence, units, digest),
    },
    activeInput: history.activeInput,
    units,
  }
}

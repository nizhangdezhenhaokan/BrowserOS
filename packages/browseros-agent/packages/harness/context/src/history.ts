/** 在固定的内部历史中校验原输入、模型响应和实际工具反馈。 */
import { isDeepStrictEqual } from 'node:util'
import {
  type ContextAssemblyRequest,
  type ContextHistoryBoundary,
  type ContextHistorySnapshot,
  type ContextHistoryUnit,
  type ContextSource,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import type { ModelAssistantMessage } from '@browseros/harness-core-api/ports/model'
import {
  modelFields,
  modelString,
  parseModelMessage,
} from '@browseros/harness-core-api/ports/model-data'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import { captureJson, parseBoundary, parseSource } from './data'

type ResponseSource = Extract<ContextSource, { type: 'model-response' }>
type ToolSource = Extract<ContextSource, { type: 'tool-invocation' }>
type Target = Pick<
  ContextAssemblyRequest['context']['execution'],
  'threadId' | 'turnId'
> & {
  readonly profileId: string
  readonly step: number
}
type ActiveStep = {
  readonly turnId: string | null
  readonly beforeStep: number | undefined
}

/** 一份已完成响应开启其提议，真实反馈才可关闭同一批调用。 */
function openResponse(
  message: ModelAssistantMessage,
  response: ResponseSource | undefined,
  retention: ContextHistoryUnit['retention'],
  active: ActiveStep,
  responses: Set<string>,
  pending: Map<string, string>,
) {
  if (response?.call.purpose.type !== 'step')
    throw new Error('助手历史缺少原模型 step')
  if (
    response.turnId === active.turnId &&
    (retention !== 'required' ||
      (active.beforeStep !== undefined &&
        response.call.purpose.step >= active.beforeStep))
  )
    throw new Error('活跃 Turn 历史包含未来步骤或未保留步骤')
  const key = JSON.stringify([
    response.turnId,
    response.call.modelRequestId,
    response.call.attempt,
  ])
  if (responses.has(key)) throw new Error('模型响应历史重复')
  responses.add(key)
  for (const part of message.content) {
    if (part.type !== 'tool-call') continue
    if (response.status !== 'completed' || pending.has(part.modelCallId))
      throw new Error('历史含重复或未完成工具提议')
    pending.set(part.modelCallId, response.turnId)
  }
}

function verifyUnit(
  unit: ContextHistoryUnit,
  responses: Set<string>,
  invocations: Set<string>,
  active: ActiveStep,
): void {
  const sources = unit.sources.filter(
    (source) => source.type === 'model-response',
  )
  const tools = new Map<string, ToolSource>()
  for (const source of unit.sources) {
    if (source.type !== 'tool-invocation') continue
    if (tools.has(source.invocationId)) throw new Error('历史工具来源重复')
    tools.set(source.invocationId, source)
  }
  let cursor = 0
  const pending = new Map<string, string>()
  const userSource = unit.sources.some(
    (source) =>
      source.type === 'events' ||
      source.type === 'compaction' ||
      source.type === 'resource' ||
      source.type === 'runtime-fact',
  )
  for (const message of unit.messages) {
    if (message.role === 'tool') {
      const source = tools.get(message.invocationId)
      if (
        !source ||
        source.turnId !== pending.get(message.modelCallId) ||
        invocations.has(message.invocationId)
      )
        throw new Error('历史工具提议与实际反馈不匹配')
      if (message.status === 'indeterminate' && unit.retention !== 'required')
        throw new Error('未知工具结果须保留')
      pending.delete(message.modelCallId)
      tools.delete(message.invocationId)
      invocations.add(message.invocationId)
      continue
    }
    if (pending.size > 0) throw new Error('历史工具反馈尚未成组')
    if (message.role === 'user') {
      if (
        message.content.length === 0 ||
        message.content.some((part) => part.text.length === 0) ||
        !userSource
      )
        throw new Error('历史用户消息缺少原文或来源')
      continue
    }
    openResponse(
      message,
      sources[cursor++],
      unit.retention,
      active,
      responses,
      pending,
    )
  }
  if (pending.size > 0 || tools.size > 0 || sources.length !== cursor)
    throw new Error('历史单元含未配对消息或来源')
}

function captureUnit(raw: JsonValue): ContextHistoryUnit {
  const unit = modelFields(raw, ['unitId', 'retention', 'sources', 'messages'])
  modelString(unit.unitId)
  if (
    (unit.retention !== 'required' && unit.retention !== 'compactable') ||
    !Array.isArray(unit.sources) ||
    unit.sources.length === 0 ||
    !Array.isArray(unit.messages) ||
    unit.messages.length === 0
  )
    throw new Error('上下文历史单元无效')
  for (const source of unit.sources) parseSource(source)
  for (const message of unit.messages) parseModelMessage(message)
  return unit as unknown as ContextHistoryUnit
}

function verifyCheckpoint(
  unit: ContextHistoryUnit,
  boundary: ContextHistoryBoundary,
  covered: Set<string>,
) {
  const source = unit.sources.find((source) => source.type === 'compaction')
  if (!source) return
  const checkpoint = source.checkpoint
  if (
    unit.sources.length !== 1 ||
    unit.messages.length !== 1 ||
    !isDeepStrictEqual(unit.messages[0], checkpoint.summary) ||
    checkpoint.source.profileId !== boundary.profileId ||
    checkpoint.source.threadId !== boundary.threadId ||
    checkpoint.source.projectorVersion !== boundary.projectorVersion ||
    checkpoint.source.revision === boundary.revision ||
    checkpoint.source.throughSeq > boundary.throughSeq
  )
    throw new Error('历史摘要与原检查点边界不一致')
  for (const id of checkpoint.coveredUnitIds) {
    if (covered.has(id)) throw new Error('历史摘要覆盖重复')
    covered.add(id)
  }
}

/** 捕获并校验完整历史；组装调用还须绑定当前执行和步骤上界。 */
export function captureHistory(
  input: unknown,
  target?: Target,
): ContextHistorySnapshot {
  const value = modelFields(captureJson(input), [
    'boundary',
    'activeInput',
    'units',
  ])
  const boundary = parseBoundary(value.boundary)
  const active =
    value.activeInput === null
      ? null
      : modelFields(value.activeInput, ['turnId', 'unitId'])
  const activeStep: ActiveStep = {
    turnId: active === null ? null : modelString(active.turnId),
    beforeStep: target?.step,
  }
  const activeUnitId = active === null ? null : modelString(active.unitId)
  if (
    boundary.projectorVersion !== MODEL_HISTORY_PROJECTOR_VERSION ||
    !Array.isArray(value.units) ||
    (target !== undefined &&
      (boundary.profileId !== target.profileId ||
        boundary.threadId !== target.threadId ||
        activeStep.turnId !== target.turnId))
  )
    throw new Error('历史与当前执行定位不一致')
  const ids = new Set<string>()
  const responses = new Set<string>()
  const invocations = new Set<string>()
  const covered = new Set<string>()
  const userEventUnits = new Map<number, number>()
  let activeSeq: number | undefined
  for (const raw of value.units) {
    const unit = captureUnit(raw)
    if (ids.has(unit.unitId)) throw new Error('上下文历史单元重复')
    ids.add(unit.unitId)
    const isUserInput =
      unit.messages.length === 1 && unit.messages[0].role === 'user'
    const events = unit.sources.filter((source) => source.type === 'events')
    for (const event of events) {
      if (event.throughSeq > boundary.throughSeq)
        throw new Error('历史来源超过固定水位')
      if (isUserInput)
        userEventUnits.set(
          event.throughSeq,
          (userEventUnits.get(event.throughSeq) ?? 0) + 1,
        )
    }
    if (unit.unitId === activeUnitId) {
      const event = events[0]
      if (
        unit.retention !== 'required' ||
        !isUserInput ||
        unit.sources.length !== 1 ||
        !event ||
        event.afterSeq + 1 !== event.throughSeq
      )
        throw new Error('活跃接纳输入缺少可核对的原事实')
      activeSeq = event.throughSeq
    }
    verifyCheckpoint(unit, boundary, covered)
    verifyUnit(unit, responses, invocations, activeStep)
  }
  if (
    (active !== null &&
      (activeSeq === undefined || userEventUnits.get(activeSeq) !== 1)) ||
    [...covered].some((id) => ids.has(id))
  )
    throw new Error('历史缺少唯一当前输入或重复保留摘要覆盖的单元')
  return value as unknown as ContextHistorySnapshot
}

/** 校验过的单元边界已经配对平衡，只选择连续可压缩区间。 */
export function* compactableRegions(units: readonly ContextHistoryUnit[]) {
  let start: number | null = null
  for (const [index, unit] of units.entries()) {
    if (unit.retention === 'compactable') start ??= index
    else if (start !== null) {
      yield [start, index] as const
      start = null
    }
  }
  if (start !== null) yield [start, units.length] as const
}

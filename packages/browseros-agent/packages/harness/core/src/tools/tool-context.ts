/** intent 准备和派发共用的执行上下文快照，活动信号由各调用方保管。 */
import type { TurnExecutionLineage } from '@browseros/harness-core-api/execution-context'
import type {
  ToolExecutionLimits,
  ToolExecutionRequest,
  ToolInvocationIntent,
  ToolInvocationOrigin,
  ToolRegistrationReference,
} from '@browseros/harness-core-api/ports/tool-executor'
import { ThreadOriginSchema } from '@browseros/harness-protocol/app/thread'
import {
  captureAuthorization,
  captureBudget,
  captureExecution,
  capturePrincipal,
  captureResources,
  deadline,
  freeze,
  identity,
  keys,
  record,
  timestamp,
} from '../access/execution-data'
import { snapshotToolJson } from './tool-schema'

/** 只读取已知自有数据字段，含 signal 的对象不直接交给 JSON 校验。 */
export function ownMember<T extends object, K extends keyof T>(
  input: T,
  key: K,
): T[K] {
  const field = Object.getOwnPropertyDescriptor(input, key)
  if (!field?.enumerable || !Object.hasOwn(field, 'value'))
    throw new Error('工具调用缺少有效数据成员')
  return field.value
}

export function jsonFields<T extends object>(
  input: T,
  fields: readonly (keyof T)[],
) {
  const selected = Object.fromEntries(
    fields.map((key) => [key, ownMember(input, key)]),
  )
  return record(snapshotToolJson(selected))
}

/** 固定注册引用在请求、账本和派发边界使用同一形状。 */
export function captureToolReference(
  input: unknown,
): ToolRegistrationReference {
  const value = record(input)
  keys(value, ['registrationId', 'revision', 'toolName'])
  return {
    registrationId: identity(value.registrationId),
    revision: identity(value.revision),
    toolName: identity(value.toolName),
  }
}

export function captureLimits(input: unknown): ToolExecutionLimits {
  const value = record(input)
  const limits = {
    maxArgumentsBytes: timestamp(value.maxArgumentsBytes),
    maxResultBytes: timestamp(value.maxResultBytes),
    maxModelContentBytes: timestamp(value.maxModelContentBytes),
    maxArtifacts: timestamp(value.maxArtifacts),
    maxResourceEffects: timestamp(value.maxResourceEffects),
  }
  keys(value, Object.keys(limits))
  return limits
}

/** 复用公共 Thread 来源，另捕获只有真实父工具调用才具备的关联。 */
export function captureLineage(input: unknown): TurnExecutionLineage {
  const value = record(input)
  if (value.type === 'root') {
    keys(value, ['type'])
    return { type: 'root' }
  }
  const { parentTurnId, parentItemId, parentInvocationId, ...threadOrigin } =
    value
  const origin = ThreadOriginSchema.parse(threadOrigin)
  if (origin.type !== 'delegation') throw new Error('工具委派来源无效')
  return {
    ...origin,
    parentTurnId: identity(parentTurnId),
    parentItemId: identity(parentItemId),
    parentInvocationId: identity(parentInvocationId),
  }
}

/** 核对 Turn 来源时使用同一份执行身份和父委派字段。 */
export function captureToolTurn(liveContext: ToolExecutionRequest['context']) {
  const data = jsonFields(liveContext, ['execution', 'lineage'])
  return freeze({
    execution: captureExecution(data.execution),
    lineage: captureLineage(data.lineage),
  })
}

/** 普通模型 step 的身份与 attempt 必须在 intent 和派发阶段使用同一规则。 */
export function captureModelCall(
  input: unknown,
): Extract<ToolInvocationOrigin, { source: 'model' }>['call'] {
  const call = record(input)
  keys(call, ['modelRequestId', 'attempt', 'purpose'])
  const purpose = record(call.purpose)
  keys(purpose, ['type', 'step'])
  const attempt = timestamp(call.attempt)
  const step = timestamp(purpose.step)
  if (purpose.type !== 'step' || step === 0 || attempt === 0)
    throw new Error('工具调用必须来自有效的模型 step')
  return {
    modelRequestId: identity(call.modelRequestId),
    attempt,
    purpose: { type: 'step', step },
  }
}

/** 单独校验持久来源。活 Turn 配对由执行入口另行检查。 */
export function captureToolOrigin(input: unknown): ToolInvocationOrigin {
  const value = record(input)
  const { source } = value
  if (source === 'external-mcp') {
    keys(value, ['source', 'clientId', 'auditId'])
    return {
      source,
      clientId: identity(value.clientId),
      auditId: identity(value.auditId),
    }
  }
  const commonFields = ['source', 'turn', 'lineage', 'itemId']
  const turn = captureExecution(value.turn)
  const lineage = captureLineage(value.lineage)
  const itemId = identity(value.itemId)
  if (source === 'tool-task') {
    keys(value, commonFields)
    return { source, turn, lineage, itemId }
  }
  if (source !== 'model') throw new Error('工具来源无效')
  keys(value, [...commonFields, 'call', 'modelCallId'])
  return {
    source,
    turn,
    lineage,
    itemId,
    call: captureModelCall(value.call),
    modelCallId: identity(value.modelCallId),
  }
}

/** 只捕获可保留的上下文，不遍历 signal 或未声明的活动字段。 */
export function captureToolContext(
  liveContext: ToolInvocationIntent['context'],
): ToolInvocationIntent['context'] {
  const contextData = jsonFields(liveContext, [
    'hostEpoch',
    'principal',
    'authorization',
    'budget',
    'resources',
    'deadlineAt',
  ])
  return freeze({
    hostEpoch: identity(contextData.hostEpoch),
    principal: capturePrincipal(contextData.principal),
    authorization: captureAuthorization(contextData.authorization),
    budget: captureBudget(contextData.budget),
    resources: captureResources(contextData.resources),
    deadlineAt: deadline(contextData.deadlineAt),
  })
}

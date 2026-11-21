/** 固定工具 intent，复用工具参数和输出共用的紧凑 JSON 遍历。 */
import { createHash } from 'node:crypto'
import type {
  ToolDescriptor,
  ToolExecutionRequest,
  ToolInvocationIntent,
  ToolInvocationOrigin,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { ItemError } from '@browseros/harness-protocol/app/item'
import {
  captureResource,
  freeze,
  identity,
  keys,
  record,
  timestamp,
} from '../access/execution-data'
import type { CoreClock } from '../core-dependencies'
import { requireSynchronousCompletion } from '../synchronous-completion'
import {
  captureLimits,
  captureToolContext,
  captureToolOrigin,
  captureToolReference,
  captureToolTurn,
  jsonFields,
  ownMember,
} from './tool-context'
import { captureToolJson, compactToolJson } from './tool-json'
import type { ToolRegistry } from './tool-registry'
import { prepareToolSchema, snapshotToolJson } from './tool-schema'
import { toolSignalAborted } from './tool-signals'

type ResolvedToolAction = Pick<ToolInvocationIntent, 'effects' | 'resources'>
type Arguments = ToolInvocationIntent['arguments']

/** Executor 提供固定的调用入口和可信的动作规则，Hook 只交回最终参数。 */
export interface ToolIntentPreparationInput {
  readonly registry: Pick<ToolRegistry, 'resolve'>
  readonly scopeId: ToolDescriptor['scopeId']
  readonly request: ToolExecutionRequest
  readonly finalArguments: unknown
  /** 调用接纳时间，须在等待 Hook、队列或审批前固定。 */
  readonly startedAt: number
  readonly now: CoreClock['now']
  /** 仅解析最终参数的实际效果和目标，未知动作应返回 undefined。 */
  readonly resolveAction: (
    descriptor: ToolDescriptor,
    args: Arguments,
    context: ToolInvocationIntent['context'],
  ) => ResolvedToolAction | undefined
}

const preparationErrors = {
  'invalid-context': '工具调用的来源、上下文或容量无效',
  'tool-unavailable': '固定工具注册不可用',
  'invalid-schema': '工具输入 Schema 无效',
  'invalid-arguments': '最终参数不匹配工具输入 Schema',
  'arguments-too-large': '最终参数超过工具调用的字节上限',
  'invalid-action': '无法解析本次工具动作的效果或资源',
  cancelled: '工具调用在准备阶段取消',
  'deadline-exceeded': '工具调用已超过有效期限',
} satisfies Record<string, string>

type PreparationErrorCode = keyof typeof preparationErrors
type PreparationFailure = {
  readonly ok: false
  readonly error: Readonly<ItemError> & { readonly code: PreparationErrorCode }
}

function refused(code: PreparationErrorCode): PreparationFailure {
  return freeze({
    ok: false,
    error: { code, message: preparationErrors[code] },
  })
}

/** 只捕获所选入口的来源，并与真实执行上下文逐字段对照。 */
function captureOrigin(
  request: ToolExecutionRequest,
  liveContext: ToolExecutionRequest['context'],
): ToolInvocationOrigin {
  const source = ownMember(request, 'source')
  if (source === 'external-mcp') {
    if ('execution' in liveContext || 'lineage' in liveContext)
      throw new Error('独立 MCP 工具调用不能借用 Turn')
    const external = jsonFields(
      request as ToolExecutionRequest<'external-mcp'>,
      ['clientId', 'auditId'],
    )
    return captureToolOrigin({ source, ...external })
  }
  if (source !== 'model' && source !== 'tool-task')
    throw new Error('工具来源无效')

  const turnRequest = request as ToolExecutionRequest<'model' | 'tool-task'>
  const turnData = jsonFields(turnRequest, ['turn', 'lineage', 'itemId'])
  const model =
    source === 'model'
      ? jsonFields(request as ToolExecutionRequest<'model'>, [
          'call',
          'modelCallId',
        ])
      : {}
  const origin = captureToolOrigin({ source, ...turnData, ...model })
  const actual = captureToolTurn(liveContext)
  if (
    origin.source === 'external-mcp' ||
    JSON.stringify(origin.turn) !== JSON.stringify(actual.execution) ||
    JSON.stringify(origin.lineage) !== JSON.stringify(actual.lineage)
  )
    throw new Error('工具调用来源与真实 Turn 不一致')
  return origin
}

/** intent 和 Executor 共用同一套调用身份、来源及原生信号捕获。 */
export function captureToolInvocation(request: ToolExecutionRequest) {
  const data = jsonFields(request, [
    'invocationId',
    'tool',
    'deadlineAt',
    'limits',
  ])
  const liveContext = ownMember(request, 'context')
  const context = captureToolContext(liveContext)
  return {
    invocationId: identity(data.invocationId),
    reference: Object.freeze(captureToolReference(data.tool)),
    origin: freeze(captureOrigin(request, liveContext)),
    context,
    requestedDeadline: timestamp(data.deadlineAt),
    limits: Object.freeze(captureLimits(data.limits)),
    signal: ownMember(request, 'signal'),
    contextSignal: ownMember(liveContext, 'signal'),
  }
}

/** 从调用接纳时起计入工具超时，已有上下文期限也参与取最小值。 */
export function effectiveToolDeadline(
  invocation: Pick<
    ReturnType<typeof captureToolInvocation>,
    'context' | 'requestedDeadline'
  >,
  startedAt: number,
  timeoutMs: number,
): number {
  return Math.min(
    invocation.requestedDeadline,
    invocation.context.deadlineAt ?? Infinity,
    startedAt + timeoutMs,
  )
}

/** 用已通过字节上限的规范 JSON 和固定 Schema 版本生成摘要。 */
function digestArguments(args: Arguments, schemaVersion: number): string {
  const digest = createHash('sha256').update(
    `browseros-tool-arguments:v1:${schemaVersion}\n`,
  )
  for (const chunk of compactToolJson(args)) digest.update(chunk, 'utf8')
  return `sha256:v1:${digest.digest('hex')}`
}

/** 动作分类来自可信规则，且须落在固定注册声明的效果集合中。 */
function captureAction(
  resolveAction: ToolIntentPreparationInput['resolveAction'],
  descriptor: ToolDescriptor,
  args: Arguments,
  context: ToolInvocationIntent['context'],
): ResolvedToolAction | undefined {
  try {
    const resolved = resolveAction(descriptor, args, context)
    // 同步规则意外返回 Promise 时只观察拒绝，晚到值不能补成有效 intent。
    if (resolved instanceof Promise)
      requireSynchronousCompletion(resolved, () => {})
    const value = record(snapshotToolJson(resolved))
    keys(value, ['effects', 'resources'])
    if (!Array.isArray(value.effects) || !Array.isArray(value.resources))
      return undefined
    const [first, ...rest] = value.effects.map((entry) => {
      const effect = descriptor.effects.find((candidate) => candidate === entry)
      if (effect === undefined) throw new Error('实际效果超出注册范围')
      return effect
    })
    if (first === undefined) return undefined
    return freeze({
      effects: [first, ...rest],
      resources: value.resources.map(captureResource),
    })
  } catch {
    return undefined
  }
}

/** 从已完成变换的参数准备一次 intent，供 Policy、Approval 和派发共用。 */
export function prepareToolIntent(
  input: ToolIntentPreparationInput,
):
  | { readonly ok: true; readonly intent: ToolInvocationIntent }
  | PreparationFailure {
  try {
    const { registry, now, resolveAction } = input
    const finalArguments = ownMember(input, 'finalArguments')
    const scopeId = identity(input.scopeId)
    const startedAt = timestamp(input.startedAt)
    const invocation = captureToolInvocation(input.request)
    const isCancelled = () =>
      toolSignalAborted(invocation.signal) ||
      toolSignalAborted(invocation.contextSignal)
    if (isCancelled()) return refused('cancelled')
    const descriptor = registry.resolve(
      scopeId,
      invocation.reference,
    )?.descriptor
    if (descriptor === undefined) return refused('tool-unavailable')
    const deadlineAt = effectiveToolDeadline(
      invocation,
      startedAt,
      descriptor.timeoutMs,
    )
    const initialTime = timestamp(now())
    if (isCancelled()) return refused('cancelled')
    if (initialTime < startedAt) return refused('invalid-context')
    if (initialTime >= deadlineAt) return refused('deadline-exceeded')

    const schema = prepareToolSchema(descriptor.inputSchema, 'arguments')
    if (!schema.ok) return refused('invalid-schema')
    const captured = captureToolJson(
      finalArguments,
      invocation.limits.maxArgumentsBytes,
    )
    if (captured.status !== 'captured')
      return refused(
        captured.status === 'too-large'
          ? 'arguments-too-large'
          : 'invalid-arguments',
      )
    const args = schema.schema.validate(captured.value)
    if (!args.ok) return refused('invalid-arguments')
    const argumentsDigest = digestArguments(
      args.value,
      descriptor.schemaVersion,
    )
    if (isCancelled()) return refused('cancelled')

    const action = captureAction(
      resolveAction,
      descriptor,
      args.value,
      invocation.context,
    )
    const preparedAt = timestamp(now())
    if (isCancelled()) return refused('cancelled')
    if (Math.max(initialTime, preparedAt) >= deadlineAt)
      return refused('deadline-exceeded')
    if (
      registry.resolve(scopeId, invocation.reference)?.descriptor !== descriptor
    )
      return refused('tool-unavailable')
    if (action === undefined) return refused('invalid-action')

    const intent: ToolInvocationIntent = Object.freeze({
      invocationId: invocation.invocationId,
      revision: crypto.randomUUID(),
      origin: invocation.origin,
      context: invocation.context,
      descriptor,
      arguments: args.value,
      argumentsDigest,
      ...action,
      deadlineAt,
      limits: invocation.limits,
    })
    return Object.freeze({ ok: true, intent })
  } catch {
    return refused('invalid-context')
  }
}

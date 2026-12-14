/** 只从已确认的唯一派发占用越过工具执行边界。 */
import type { PersistenceWriteResult } from '@browseros/harness-core-api/ports/persistence'
import type {
  PolicyService,
  ToolPolicyDispatchRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolInvocationIntent,
  ToolInvocationOutcome,
  ToolInvocationSnapshot,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import { ApprovalRespondResultSchema } from '@browseros/harness-protocol/app/approval'
import {
  type ItemError,
  ItemErrorSchema,
} from '@browseros/harness-protocol/app/item'
import { identity, keys, record, timestamp } from '../access/execution-data'
import type { CoreClock } from '../core-dependencies'
import { bindDependencyMethod } from '../dependency-member'
import {
  captureModelCall,
  captureToolContext,
  captureToolTurn,
  ownMember,
} from './tool-context'
import { sameToolData } from './tool-json'
import type { RegisteredTool, ToolRegistry } from './tool-registry'
import {
  captureToolInvocationSnapshot,
  captureToolOutcome,
  confirmedToolWrite,
  type ToolOutcomeCapture,
} from './tool-result'
import {
  type PreparedToolSchema,
  prepareToolSchema,
  snapshotToolJson,
} from './tool-schema'
import { fuseToolSignals, toolSignalAborted } from './tool-signals'

type AuthorizedSnapshot = Extract<
  ToolInvocationSnapshot,
  { status: 'authorized' }
>

/** 只在实际已占用的工具体内提供原 authorized 快照，普通 intent 副本不能取得此证明。 */
const activeDispatches = new WeakMap<
  ToolInvocationIntent,
  {
    readonly snapshot: AuthorizedSnapshot
    readonly signal: AbortSignal
    readonly expiresAt: number
    readonly revalidate: () => Promise<boolean>
    readonly markEntered: () => void
  }
>()

export function activeToolDispatch(intent: ToolInvocationIntent) {
  return activeDispatches.get(intent)
}

/** 占用须在权威短事务核对原 authorized 版本、运行状态及预算，且只能成功一次。 */
export interface ToolDispatchDependencies {
  readonly registry: Pick<ToolRegistry, 'resolve'>
  readonly policy: Pick<PolicyService, 'revalidateDispatch'>
  readonly clock: CoreClock
  /** committed 只确认新取得的排他占用，并返回原授权快照，不提前记为实际派发。 */
  readonly claimDispatch: (
    snapshot: AuthorizedSnapshot,
    signal: AbortSignal,
  ) => Promise<PersistenceWriteResult<AuthorizedSnapshot>>
}

export interface ToolDispatchInput {
  readonly authorized: AuthorizedSnapshot
  readonly request: ToolPolicyDispatchRequest
  /** 由单次执行 owner 按固定 intent 期限触发并负责释放。 */
  readonly deadlineSignal: AbortSignal
}

/** 未取得占用不得就原调用发布终态，原尝试可能需要从权威账本核对。 */
export type ToolDispatchReport =
  | { readonly status: 'blocked'; readonly error: Readonly<ItemError> }
  | { readonly status: 'observed'; readonly observation: ToolOutcomeCapture }

const dispatchMessages = {
  'invalid-dispatch-binding': '工具派发上下文与原授权绑定不一致',
  'dispatch-claim-unconfirmed': '工具派发占用尚未确认',
  'dispatch-check-unavailable': '工具派发检查未完成',
  'tool-unavailable': '固定工具注册已不可用',
  'invalid-output-schema': '固定工具输出 Schema 无效',
  cancelled: '工具派发前已取消',
  'deadline-exceeded': '工具调用或审批的有效期限已到',
  'policy-unavailable': '派发前策略复核未返回可用决定',
  'policy-denied': '当前策略拒绝派发工具',
  'policy-changed': '派发前策略版本已变化',
  'dispatch-unknown': '工具边界返回异常，发送和结果需要核对',
} as const
type DispatchErrorCode = keyof typeof dispatchMessages

function dispatchError(code: DispatchErrorCode): Readonly<ItemError> {
  return Object.freeze({ code, message: dispatchMessages[code] })
}

function blocked(code: DispatchErrorCode): ToolDispatchReport {
  return Object.freeze({ status: 'blocked', error: dispatchError(code) })
}

function observed(observation: ToolOutcomeCapture): ToolDispatchReport {
  return Object.freeze({ status: 'observed', observation })
}

function localOutcome(outcome: ToolInvocationOutcome): ToolDispatchReport {
  return observed(Object.freeze({ ok: true, outcome: Object.freeze(outcome) }))
}

function beforeDispatch(code: DispatchErrorCode): ToolDispatchReport {
  return localOutcome({
    status: 'failed',
    dispatch: 'not-dispatched',
    output: null,
    error: dispatchError(code),
  })
}

/** 适配器可报告明确边界观察；裸异常不证明未发送或已失败。 */
type BoundaryRejection = Exclude<ToolInvocationOutcome, { status: 'succeeded' }>
const boundaryReports = new WeakMap<
  object,
  { readonly intent: ToolInvocationIntent; readonly outcome: BoundaryRejection }
>()

export function toolBoundaryRejection(
  intent: ToolInvocationIntent,
  outcome: BoundaryRejection,
): Error {
  const copy = snapshotToolJson(outcome)
  if (copy === undefined || record(copy).status === 'succeeded')
    throw new Error('工具边界异常报告无效')
  const error = new Error('工具边界已报告操作观察')
  boundaryReports.set(error, {
    intent,
    outcome: copy as unknown as BoundaryRejection,
  })
  return error
}

function captureAuthorized(input: AuthorizedSnapshot) {
  const snapshot = captureToolInvocationSnapshot(input)
  if (snapshot.status !== 'authorized')
    throw new Error('工具账本尚无原始 authorized 快照')
  return snapshot
}

/** 原准备评估与已消费授权配对，返回本次能使用的最晚时间。 */
export function captureToolPreparationBinding(
  input: unknown,
  snapshot: AuthorizedSnapshot,
) {
  const { authorization, intent } = snapshot
  const evaluation = record(snapshotToolJson(input))
  keys(evaluation, [
    'phase',
    'decision',
    'evaluationId',
    'invocationId',
    'intentRevision',
    'scopeId',
    'policyRevision',
    'evaluatedAt',
    'approval',
    'error',
  ])
  identity(evaluation.evaluationId)
  timestamp(evaluation.evaluatedAt)
  if (
    evaluation.phase !== 'preparation' ||
    evaluation.error !== null ||
    evaluation.invocationId !== snapshot.invocationId ||
    evaluation.intentRevision !== intent.revision ||
    identity(evaluation.scopeId) !== authorization.scopeId ||
    identity(evaluation.policyRevision) !== authorization.policyRevision ||
    authorization.scopeId !== intent.context.authorization.scopeId
  )
    throw new Error('准备评估与原授权绑定不一致')

  if (
    evaluation.decision === 'allow' &&
    evaluation.approval === null &&
    authorization.approval === null
  )
    return { evaluation, expiresAt: intent.deadlineAt }
  if (
    evaluation.decision !== 'approval-required' ||
    authorization.approval === null ||
    intent.origin.source === 'external-mcp'
  )
    throw new Error('当前调用缺少可用的一次审批消费')

  const template = record(evaluation.approval)
  keys(template, [
    'reason',
    'argumentsSummary',
    'resourceScopeSummary',
    'expiresAt',
  ])
  identity(template.reason)
  if (
    typeof template.argumentsSummary !== 'string' ||
    typeof template.resourceScopeSummary !== 'string'
  )
    throw new Error('原审批显示摘要无效')
  const expiresAt = timestamp(template.expiresAt)
  const consumption = authorization.approval
  keys(record(consumption), [
    'consumptionId',
    'decision',
    'intentRevision',
    'consumedAt',
  ])
  const decision = ApprovalRespondResultSchema.parse(consumption.decision)
  identity(consumption.consumptionId)
  const consumedAt = timestamp(consumption.consumedAt)
  if (
    consumption.intentRevision !== intent.revision ||
    decision.decision !== 'approve_once' ||
    decision.invocationId !== snapshot.invocationId ||
    decision.threadId !== intent.origin.turn.threadId ||
    decision.turnId !== intent.origin.turn.turnId ||
    decision.decidedAt >= expiresAt ||
    consumedAt >= expiresAt ||
    expiresAt > intent.deadlineAt
  )
    throw new Error('原审批消费与工具调用不一致')
  return { evaluation, expiresAt }
}

/** 把活上下文投影与 intent 对照，另捕获真正的 Turn 来源。 */
function captureDispatchRequest(
  request: ToolPolicyDispatchRequest,
  snapshot: AuthorizedSnapshot,
) {
  const { intent, authorization } = snapshot
  const context = ownMember(request, 'context')
  const captured = captureToolContext(context)
  const source = ownMember(request, 'source')
  if (
    (source !== 'external-mcp' &&
      source !== 'model' &&
      source !== 'tool-task') ||
    source !== intent.origin.source ||
    !sameToolData(captured, intent.context) ||
    !sameToolData(ownMember(request, 'intent'), intent) ||
    !sameToolData(ownMember(request, 'authorization'), authorization)
  )
    throw new Error('工具派发请求与原授权绑定不一致')

  const contextSignal = ownMember(context, 'signal')
  const contextData = { ...captured, signal: contextSignal }
  if (source === 'external-mcp') {
    if ('execution' in context || 'lineage' in context)
      throw new Error('独立 MCP 调用不能借用 Turn 上下文')
    return Object.freeze(contextData)
  }
  if (intent.origin.source === 'external-mcp')
    throw new Error('工具来源与 Turn 不一致')
  if (intent.origin.source === 'model') {
    captureModelCall(intent.origin.call)
    identity(intent.origin.modelCallId)
  }
  const turn = captureToolTurn(context)
  if (
    !sameToolData(turn.execution, intent.origin.turn) ||
    !sameToolData(turn.lineage, intent.origin.lineage)
  )
    throw new Error('工具派发使用了不同的 Turn 或委派')
  return Object.freeze({ ...contextData, ...turn })
}

/** 匹配新鲜复核回执的原调用、范围和版本，只放行明确的 allow。 */
function policyDenial(
  result: unknown,
  request: ToolPolicyDispatchRequest,
): DispatchErrorCode | null {
  try {
    const decision = record(snapshotToolJson(result))
    keys(decision, [
      'phase',
      'decision',
      'evaluationId',
      'invocationId',
      'intentRevision',
      'scopeId',
      'policyRevision',
      'evaluatedAt',
      'error',
    ])
    timestamp(decision.evaluatedAt)
    if (
      decision.phase !== 'dispatch' ||
      identity(decision.evaluationId) === request.evaluation.evaluationId ||
      decision.invocationId !== request.intent.invocationId ||
      decision.intentRevision !== request.intent.revision ||
      decision.scopeId !== request.authorization.scopeId
    )
      return 'policy-unavailable'
    if (
      decision.decision === 'deny' &&
      ItemErrorSchema.safeParse(decision.error).success
    )
      return 'policy-denied'
    if (decision.decision !== 'allow' || decision.error !== null)
      return 'policy-unavailable'
    return identity(decision.policyRevision) ===
      request.authorization.policyRevision
      ? null
      : 'policy-changed'
  } catch {
    return 'policy-unavailable'
  }
}

/** 已进入工具体后继续等待适配器，不把晚到的本地取消改写成远端终态。 */
async function runTool(
  tool: RegisteredTool,
  snapshot: AuthorizedSnapshot,
  signal: AbortSignal,
  schema: PreparedToolSchema,
  expiresAt: number,
  revalidate: () => Promise<boolean>,
  markEntered: () => void,
): Promise<ToolDispatchReport> {
  const { intent } = snapshot
  let output: ToolOutput
  activeDispatches.set(
    intent,
    Object.freeze({ snapshot, signal, expiresAt, revalidate, markEntered }),
  )
  try {
    output = await tool.execute(intent, signal)
  } catch (error) {
    const reported =
      error !== null && typeof error === 'object'
        ? boundaryReports.get(error)
        : undefined
    if (reported?.intent === intent) {
      try {
        return observed(
          captureToolOutcome(reported.outcome, schema, intent.limits),
        )
      } catch {
        // 无效的适配器证据保留为待核对的发送窗口。
      }
    }
    return localOutcome({
      status: 'indeterminate',
      dispatch: 'unknown',
      output: null,
      error: dispatchError('dispatch-unknown'),
    })
  } finally {
    activeDispatches.delete(intent)
  }
  return observed(
    captureToolOutcome(
      { status: 'succeeded', dispatch: 'dispatched', output, error: null },
      schema,
      intent.limits,
    ),
  )
}

function checkStop(
  signal: AbortSignal,
  deadlineSignal: AbortSignal,
  expiresAt: number,
  now: CoreClock['now'],
): 'deadline-exceeded' | 'cancelled' | null {
  if (toolSignalAborted(deadlineSignal) || timestamp(now()) >= expiresAt)
    return 'deadline-exceeded'
  return toolSignalAborted(signal) ? 'cancelled' : null
}

function stopBeforeDispatch(
  reason: 'deadline-exceeded' | 'cancelled',
): ToolDispatchReport {
  return reason === 'deadline-exceeded'
    ? beforeDispatch(reason)
    : localOutcome({
        status: 'cancelled',
        dispatch: 'not-dispatched',
        output: null,
        error: null,
      })
}

/** 权威边界的同步异常与 Promise 拒绝都缺少正面证据。 */
async function readBoundary<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch {
    return undefined
  }
}

/** 获得唯一占用后复核策略，紧邻调用同步复查注册、取消与期限。 */
export async function dispatchTool(
  input: ToolDispatchInput,
  dependencies: ToolDispatchDependencies,
  onEntered?: () => void,
): Promise<ToolDispatchReport> {
  let plan: ReturnType<typeof captureDispatchPlan>
  try {
    plan = captureDispatchPlan(input, dependencies)
  } catch {
    return blocked('invalid-dispatch-binding')
  }
  const {
    intent,
    snapshot,
    signal,
    dispose,
    resolve,
    now,
    claim,
    revalidate,
    request,
    expiresAt,
    deadlineSignal,
  } = plan
  try {
    let schema: PreparedToolSchema
    let tool: RegisteredTool | undefined
    try {
      const stopped = checkStop(signal, deadlineSignal, expiresAt, now)
      if (stopped) return blocked(stopped)
      const initialTool = resolve(
        intent.descriptor.scopeId,
        intent.descriptor.reference,
      )
      if (
        !initialTool ||
        !sameToolData(initialTool.descriptor, intent.descriptor)
      )
        return blocked('tool-unavailable')
      const prepared = prepareToolSchema(
        intent.descriptor.outputSchema,
        'output',
      )
      if (!prepared.ok) return blocked('invalid-output-schema')
      schema = prepared.schema
      const beforeClaim = checkStop(signal, deadlineSignal, expiresAt, now)
      if (beforeClaim) return blocked(beforeClaim)

      const result = await readBoundary(() => claim(snapshot, signal))
      if (!confirmedToolWrite(snapshot, result))
        return blocked('dispatch-claim-unconfirmed')
      const afterClaim = checkStop(signal, deadlineSignal, expiresAt, now)
      if (afterClaim) return stopBeforeDispatch(afterClaim)

      const policy = await readBoundary(() => revalidate(request))
      const afterPolicy = checkStop(signal, deadlineSignal, expiresAt, now)
      if (afterPolicy) return stopBeforeDispatch(afterPolicy)
      const denied = policyDenial(policy, request)
      if (denied) return beforeDispatch(denied)
      tool = resolve(intent.descriptor.scopeId, intent.descriptor.reference)
      if (!tool || !sameToolData(tool.descriptor, intent.descriptor))
        return beforeDispatch('tool-unavailable')
      const beforeCall = checkStop(signal, deadlineSignal, expiresAt, now)
      if (beforeCall) return stopBeforeDispatch(beforeCall)
    } catch {
      return blocked('dispatch-check-unavailable')
    }
    let entered = false
    const markEntered = () => {
      if (entered) return
      entered = true
      try {
        void Promise.resolve(onEntered?.()).catch(() => {})
      } catch {
        // 协调通知失败不能丢弃已启动的工具观察。
      }
    }
    // 网络适配器异步准备期间保留原已核销授权，真实 I/O 前可重读策略。
    const report = runTool(
      tool,
      snapshot,
      signal,
      schema,
      expiresAt,
      async () =>
        !entered &&
        !checkStop(signal, deadlineSignal, expiresAt, now) &&
        !policyDenial(await readBoundary(() => revalidate(request)), request) &&
        !entered &&
        !checkStop(signal, deadlineSignal, expiresAt, now),
      markEntered,
    )
    if (!tool.reportsDispatch) markEntered()
    const result = await report
    if (!entered && result.status === 'observed') {
      const { observation } = result
      const dispatch = observation.ok
        ? observation.outcome.dispatch
        : observation.dispatch
      // 远端已发送却未收到进入回执时，原唯一占用只允许记录未知。
      if (dispatch !== 'not-dispatched' && dispatch !== 'unknown')
        return blocked('invalid-dispatch-binding')
    }
    return result
  } finally {
    dispose()
  }
}

function captureDispatchPlan(
  input: ToolDispatchInput,
  dependencies: ToolDispatchDependencies,
) {
  const snapshot = captureAuthorized(ownMember(input, 'authorized'))
  const original = ownMember(input, 'request')
  const { evaluation, expiresAt } = captureToolPreparationBinding(
    ownMember(original, 'evaluation'),
    snapshot,
  )
  const context = captureDispatchRequest(original, snapshot)
  const deadlineSignal = ownMember(input, 'deadlineSignal')
  const resolve = bindDependencyMethod(
    ownMember(dependencies, 'registry'),
    'resolve',
  )
  const revalidate = bindDependencyMethod(
    ownMember(dependencies, 'policy'),
    'revalidateDispatch',
  )
  const now = bindDependencyMethod(ownMember(dependencies, 'clock'), 'now')
  const claim = bindDependencyMethod(dependencies, 'claimDispatch')
  const { signal, dispose } = fuseToolSignals(
    ownMember(original, 'signal'),
    context.signal,
    deadlineSignal,
  )
  const { intent, authorization } = snapshot
  // 来源、上下文及原准备决定和审批消费的配对已经核对。
  const request = Object.freeze({
    source: intent.origin.source,
    context,
    intent,
    authorization,
    evaluation,
    signal,
  }) as unknown as ToolPolicyDispatchRequest
  return {
    snapshot,
    intent,
    signal,
    dispose,
    resolve,
    now,
    claim,
    revalidate,
    request,
    expiresAt: Math.min(expiresAt, context.deadlineAt ?? Infinity),
    deadlineSignal,
  }
}

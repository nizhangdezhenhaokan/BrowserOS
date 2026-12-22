/**
 * 统一工具调用。事件等待和观察通知改自 DeepSeek Harness 的 timer.ts 及 tools/src/index.ts。
 *
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { Observability } from '@browseros/harness-core-api/ports/observability'
import type { PersistenceWriteResult } from '@browseros/harness-core-api/ports/persistence'
import type {
  PolicyService,
  ToolPolicyDecision,
  ToolPolicyDispatchRequest,
  ToolPolicyEvaluationRequest,
} from '@browseros/harness-core-api/ports/policy'
import type {
  ToolDescriptor,
  ToolExecutionEvent,
  ToolExecutionRequest,
  ToolExecutionResult,
  ToolExecutor,
  ToolInvocationIntent,
  ToolInvocationOrigin,
  ToolInvocationOutcome,
  ToolInvocationSnapshot,
  ToolRun,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type ApprovalRespondResult,
  ApprovalRespondResultSchema,
  type PendingApproval,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import {
  type ItemError,
  ItemErrorSchema,
} from '@browseros/harness-protocol/app/item'
import { identity, keys, record, timestamp } from '../access/execution-data'
import { captureCaller } from '../access/service-boundary'
import { bindDependencyMethod } from '../dependency-member'
import type { HookRegistry, HookToolRun } from '../hooks/hook-types'
import { captureWriteConfirmation } from '../persistence/projection-transaction'
import { observeOperation } from '../runtime/observations'
import type { TurnControllerDependencies } from '../runtime/turn-controller'
import { requireSynchronousCompletion } from '../synchronous-completion'
import { ownMember } from './tool-context'
import {
  dispatchTool,
  type ToolDispatchDependencies,
  type ToolDispatchReport,
} from './tool-dispatch'
import {
  captureToolInvocation,
  effectiveToolDeadline,
  prepareToolIntent,
  type ToolIntentPreparationInput,
} from './tool-intent'
import { captureToolJson } from './tool-json'
import {
  captureToolInvocationSnapshot,
  confirmedToolWrite,
  prepareToolResultCommit,
  type ToolOutcomeCapture,
  unconfirmedToolResult,
} from './tool-result'
import { prepareToolSchema, snapshotToolJson } from './tool-schema'
import { fuseToolSignals, toolSignalAborted } from './tool-signals'

type Prepared = Extract<ToolInvocationSnapshot, { status: 'prepared' }>
type Authorized = Extract<ToolInvocationSnapshot, { status: 'authorized' }>
type Dispatched = Extract<ToolInvocationSnapshot, { status: 'dispatched' }>
type Terminal = ReturnType<typeof prepareToolResultCommit>['snapshot']
type Indeterminate = Extract<Terminal, { status: 'indeterminate' }>
type BoundarySnapshot = Authorized | Dispatched | Indeterminate
type UnresolvedObservation = Extract<ToolOutcomeCapture, { ok: false }>
type Unconfirmed = Extract<ToolExecutionResult, { status: 'unconfirmed' }>
type ObservationRecord = {
  readonly snapshot: BoundarySnapshot
  readonly observation: UnresolvedObservation
}
type BeforeDispatch = Extract<
  ToolInvocationOutcome,
  { dispatch: 'not-dispatched' }
>
type Pending = {
  readonly snapshot: Prepared & { readonly intent: ToolInvocationIntent }
  readonly approval: Readonly<PendingApproval>
}

/** 供受信工具报告与原 intent 绑定的已确认失败或取消。 */
export { activeToolDispatch, toolBoundaryRejection } from './tool-dispatch'
/** 供同一只读事务内的任务投影复核账本与历史输出 Schema。 */
export { captureToolInvocationSnapshot }

/** Core/Storage 组合提供的私有事务口。各次写入按原版本比较，连同相关事实与投影提交。 */
export interface ToolExecutionLedger {
  /** 只有首次插入 invocationId 才返回 committed，已存在时回滚。 */
  readonly admit: (
    initial: Prepared,
    context: ToolExecutionRequest['context'],
    signal: AbortSignal,
  ) => Promise<PersistenceWriteResult<Prepared>>
  /** 同时提交最终 intent、待决审批及原 Thread 事实。 */
  readonly requestApproval: (
    previous: Prepared,
    pending: Pending,
    signal: AbortSignal,
  ) => Promise<PersistenceWriteResult<Pending>>
  /** 校验实际决定和期限，并在一次事务内保存 intent、授权及所需的唯一审批消费。 */
  readonly authorize: (
    previous: Prepared,
    next: Authorized,
    evaluation: ToolPolicyDispatchRequest['evaluation'],
    pending: Readonly<PendingApproval> | null,
    signal: AbortSignal,
  ) => Promise<PersistenceWriteResult<Authorized>>
  readonly claimDispatch: ToolDispatchDependencies['claimDispatch']
  /** 核对原授权版本与占用，记录已进入本地派发窗口。 */
  readonly recordDispatch: (
    previous: Authorized,
    next: Dispatched,
  ) => Promise<PersistenceWriteResult<Dispatched>>
  /** 独立于调用取消结算。晚到的真实证据可按原 indeterminate 版本核对结算。 */
  readonly settle: (
    previous: Prepared | BoundarySnapshot,
    next: Terminal,
    context: ToolExecutionRequest['context'],
  ) => Promise<PersistenceWriteResult<Terminal>>
  /** 按原快照及占用保存有界证据，回执须确认同一份快照与证据。 */
  readonly retainObservation: (
    record: ObservationRecord,
  ) => Promise<PersistenceWriteResult<ObservationRecord>>
  /** 只读当前提交快照，由后端核验实际调用的 Profile、主体及访问权。 */
  readonly read: ToolExecutor['read']
}

/** 装配方提供真实策略、账本和审批等待。Hook 仅返回候选参数。 */
export interface ToolExecutorDependencies
  extends Pick<ToolDispatchDependencies, 'registry' | 'clock'>,
    Pick<TurnControllerDependencies, 'scheduleDeadline'> {
  readonly policy: PolicyService
  readonly ledger: ToolExecutionLedger
  readonly resolveScope: (
    context: ToolExecutionRequest['context'],
    origin: ToolInvocationOrigin,
    /** 动态注册按原引用选择私有作用域。 */
    reference: ToolDescriptor['reference'],
  ) => ToolDescriptor['scopeId'] | undefined
  readonly resolveAction: ToolIntentPreparationInput['resolveAction']
  /** 获取已提交的决定，返回前收尾本次等待。null 表示无法取得决定。 */
  readonly waitForApproval: (
    pending: Readonly<PendingApproval>,
    signal: AbortSignal,
    caller: Extract<CallerContext, { type: 'internal' }>,
  ) => Promise<Readonly<ApprovalRespondResult> | null>
  readonly transformArguments?: (
    descriptor: ToolDescriptor,
    args: ToolInvocationIntent['arguments'],
    signal: AbortSignal,
  ) => unknown | Promise<unknown>
  /** 结果确定后仅观察。观察者自行管理后续异步活动。 */
  readonly onSettled?: (result: ToolExecutionResult) => unknown
  readonly observability?: Observability
  /** 接纳与执行共用同一 Registry，强制策略继续直接调用。 */
  readonly hooks?: HookRegistry
}

const messages = {
  'duplicate-invocation': '工具调用身份已存在，请按原身份核对',
  'admission-unconfirmed': '工具调用接纳尚未确认',
  'tool-unavailable': '固定工具注册在当前范围内不可用',
  'invalid-arguments': '工具参数必须是有效 JSON',
  'arguments-too-large': '工具参数超过调用的字节上限',
  'invalid-output-schema': '固定工具输出 Schema 无效',
  'argument-hook-failed': '工具参数变换未完成',
  'policy-unavailable': '工具准备阶段没有可用的策略决定',
  'policy-denied': '当前策略拒绝工具调用',
  'approval-unavailable': '本次工具调用无法取得有效审批',
  'approval-commit-unconfirmed': '工具待决审批提交尚未确认',
  'approval-rejected': '本次工具调用已被拒绝',
  'authorization-commit-unconfirmed': '工具授权及必要的审批消费提交尚未确认',
  'deadline-exceeded': '工具调用或审批的有效期限已到',
  'dispatch-deadline-exceeded': '工具派发窗口到期，操作结果需要核对',
  'observation-commit-unconfirmed': '工具原操作证据的移交尚未确认',
  'execution-unavailable': '工具执行阶段未完成，需要核对原调用',
} as const

function executorError(code: keyof typeof messages): Readonly<ItemError> {
  return Object.freeze({ code, message: messages[code] })
}

function localFailure(error: Readonly<ItemError>): BeforeDispatch {
  return { status: 'failed', dispatch: 'not-dispatched', output: null, error }
}

const cancelled = Object.freeze({
  status: 'cancelled',
  dispatch: 'not-dispatched',
  output: null,
  error: null,
} satisfies BeforeDispatch)

/** 即使调用者提早离开事件流，原句柄仍保留未移交的有界证据。 */
export class ToolObservationHandoffError extends Error {
  constructor(readonly result: Unconfirmed) {
    super(messages['observation-commit-unconfirmed'])
  }
}

/** 已存在的调用属于原 owner，重复请求只交付接纳冲突。 */
class DuplicateToolInvocationError extends Error {
  constructor() {
    super(messages['duplicate-invocation'])
  }
}

/** 可信端口的同步抛错与异步拒绝都无法提供正面回执。 */
async function attempt<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call()
  } catch {
    return undefined
  }
}

/** 每次至多推送三个已提交快照、一次审批通知和一次结算。 */
function toolEvents(onReturn: () => void) {
  type Read = IteratorResult<ToolExecutionEvent>
  const queued: ToolExecutionEvent[] = []
  const eof = Object.freeze({ done: true, value: undefined } as const)
  let nextTask: ReturnType<typeof Promise.withResolvers<Read>> | undefined
  let failure: Error | undefined
  let closed = false
  let reading = false
  const endRead = (item: Read) => {
    const task = nextTask
    nextTask = undefined
    task?.resolve(item)
  }
  const events: ToolRun['events'] = Object.freeze({
    [Symbol.asyncIterator](): AsyncIterator<ToolExecutionEvent> {
      if (reading) throw new Error('单次工具事件只允许一个消费者')
      reading = true
      return {
        async next() {
          const event = queued.shift()
          if (event !== undefined) return { done: false, value: event }
          if (failure) throw failure
          if (closed) return eof
          if (nextTask) throw new Error('工具事件已有待读取项')
          nextTask = Promise.withResolvers<Read>()
          return nextTask.promise
        },
        async return() {
          queued.length = 0
          if (!closed) {
            closed = true
            endRead(eof)
            onReturn()
          }
          return eof
        },
      }
    },
  })
  return {
    events,
    emit(event: ToolExecutionEvent) {
      if (closed) return
      Object.freeze(event)
      if (nextTask) endRead({ done: false, value: event })
      else queued.push(event)
      if (event.type === 'settled') closed = true
    },
    fail(error = new Error('工具执行未能形成结算事件')) {
      if (closed) return
      failure = error
      closed = true
      nextTask?.reject(failure)
      nextTask = undefined
    },
  }
}

/** 独立观察已进入边界的调用期限，原工具 Promise 仍由执行 owner 等待。 */
async function reportBeforeDeadline(
  report: Promise<ToolDispatchReport>,
  signal: AbortSignal,
): Promise<ToolDispatchReport | 'deadline'> {
  const deadline = Promise.withResolvers<'deadline'>()
  const onDue = () => deadline.resolve('deadline')
  signal.addEventListener('abort', onDue, { once: true })
  try {
    if (toolSignalAborted(signal)) onDue()
    return await Promise.race([report, deadline.promise])
  } finally {
    signal.removeEventListener('abort', onDue)
  }
}

/** 策略准备回执必须绑定最终 intent、最大授权范围及实际策略版本。 */
function captureEvaluation(
  input: unknown,
  intent: ToolInvocationIntent,
): ToolPolicyDecision {
  const value = record(snapshotToolJson(input))
  keys(value, [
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
  identity(value.evaluationId)
  timestamp(value.evaluatedAt)
  if (
    value.phase !== 'preparation' ||
    value.invocationId !== intent.invocationId ||
    value.intentRevision !== intent.revision ||
    value.scopeId !== intent.context.authorization.scopeId
  )
    throw new Error('工具准备策略绑定不一致')
  if (value.decision === 'deny') {
    if (value.policyRevision !== null) identity(value.policyRevision)
    if (
      value.approval !== null ||
      !ItemErrorSchema.safeParse(value.error).success
    )
      throw new Error('工具策略拒绝回执无效')
  } else {
    identity(value.policyRevision)
    if (value.error !== null) throw new Error('工具策略准入回执无效')
    if (value.decision === 'allow' && value.approval === null)
      return value as unknown as ToolPolicyDecision
    if (value.decision !== 'approval-required')
      throw new Error('工具策略决定无效')
    const approval = record(value.approval)
    keys(approval, [
      'reason',
      'argumentsSummary',
      'resourceScopeSummary',
      'expiresAt',
    ])
    identity(approval.reason)
    identity(approval.resourceScopeSummary)
    if (
      typeof approval.argumentsSummary !== 'string' ||
      timestamp(approval.expiresAt) > intent.deadlineAt
    )
      throw new Error('工具策略的审批要求无效')
  }
  return value as unknown as ToolPolicyDecision
}

function makePending(
  intent: ToolInvocationIntent,
  evaluation: Extract<ToolPolicyDecision, { decision: 'approval-required' }>,
  requestedAt: number,
): Readonly<PendingApproval> {
  const { origin } = intent
  if (origin.source === 'external-mcp') throw new Error('独立调用没有审批路由')
  return Object.freeze(
    PendingApprovalSchema.parse({
      ...evaluation.approval,
      approvalId: crypto.randomUUID(),
      profileId: intent.context.principal.profileId,
      threadId: origin.turn.threadId,
      turnId: origin.turn.turnId,
      invocationId: intent.invocationId,
      toolName: intent.descriptor.reference.toolName,
      argumentsDigest: intent.argumentsDigest,
      policyRevision: evaluation.policyRevision,
      requestedAt,
      ...(origin.lineage.type === 'delegation'
        ? { delegationId: origin.lineage.delegationId }
        : {}),
    }),
  )
}

/** 账本的决定回执与原审批定位和有效时间逐项对应。 */
export function captureApprovalDecision(
  input: unknown,
  pending: Readonly<PendingApproval>,
  now: number,
) {
  const result = ApprovalRespondResultSchema.safeParse(snapshotToolJson(input))
  if (!result.success) return undefined
  const decision = result.data
  if (
    decision.approvalId !== pending.approvalId ||
    decision.threadId !== pending.threadId ||
    decision.turnId !== pending.turnId ||
    decision.invocationId !== pending.invocationId ||
    decision.decidedAt < pending.requestedAt ||
    decision.decidedAt >= pending.expiresAt ||
    decision.decidedAt > now
  )
    return undefined
  return Object.freeze(decision)
}

/** 先捕获外层数据，后续等待不会改读调用者提供的对象。 */
function captureRequest(input: ToolExecutionRequest) {
  const invocation = captureToolInvocation(input)
  const { origin, context } = invocation
  const live = { ...context, signal: invocation.contextSignal }
  const liveContext = Object.freeze(
    origin.source === 'external-mcp'
      ? live
      : { ...live, execution: origin.turn, lineage: origin.lineage },
  )
  const argumentsSnapshot = captureToolJson(
    ownMember(input, 'arguments'),
    invocation.limits.maxArgumentsBytes,
  )
  return { invocation, liveContext, argumentsSnapshot }
}

/** 一次调用的阶段推进。失败与取消只使用已证明的本地或边界证据。 */
async function runInvocation(
  input: ReturnType<typeof captureRequest>,
  startedAt: number,
  owner: {
    readonly signal: AbortSignal
    readonly deadlineSignal: AbortSignal
    readonly schedule: (at: number, onDue?: () => void) => void
    readonly emit: (event: ToolExecutionEvent) => void
    readonly publishResult: (result: ToolExecutionResult) => void
    readonly hooks?: HookToolRun
  },
  deps: ToolExecutorDependencies,
): Promise<ToolExecutionResult> {
  const { invocation, liveContext, argumentsSnapshot } = input
  // 来源、主体和 invocationId 均来自已捕获的实际调用，不复制参数或返回值。
  const trace = {
    scope: 'tool',
    span: null,
    hostEpoch: liveContext.hostEpoch,
    principal: liveContext.principal,
    invocationId: invocation.invocationId,
    origin: invocation.origin,
  } as const
  const { ledger, registry, clock, policy } = deps
  const { signal, deadlineSignal, emit } = owner
  const original = {
    invocationId: invocation.invocationId,
    origin: invocation.origin,
    tool: invocation.reference,
  }
  const initial: Prepared = Object.freeze({
    ...original,
    status: 'prepared',
    intent: null,
    authorization: null,
    revision: crypto.randomUUID(),
    requestedAt: startedAt,
    updatedAt: startedAt,
  })
  let active: Prepared | BoundarySnapshot = initial
  let intent: ToolInvocationIntent | null = null
  let lastTime = startedAt
  let deadlineAt = effectiveToolDeadline(invocation, startedAt, Infinity)
  let claimAttempted = false
  const now = () => {
    lastTime = Math.max(lastTime, timestamp(clock.now()))
    return lastTime
  }
  const stopped = () => {
    if (toolSignalAborted(deadlineSignal) || now() >= deadlineAt)
      return localFailure(executorError('deadline-exceeded'))
    return toolSignalAborted(signal) ? cancelled : undefined
  }
  const uncertain = (
    error: Readonly<ItemError>,
    dispatch: ToolInvocationOutcome['dispatch'] = 'not-dispatched',
    observation?: UnresolvedObservation,
  ) => {
    if (dispatch === 'not-dispatched')
      return unconfirmedToolResult(
        {
          ...original,
          intent,
          authorization: active.authorization,
          dispatch,
          outcome: null,
        },
        error,
        observation,
      )
    if (active.status === 'prepared') throw new Error('缺少原派发授权')
    return unconfirmedToolResult(
      {
        ...original,
        intent: active.intent,
        authorization: active.authorization,
        dispatch,
        outcome: null,
      },
      error,
      observation,
    )
  }
  const observedAt = () => {
    // 保留已知操作观察，即使此时无法取得新的墙钟读数。
    try {
      now()
    } catch {
      /* 最后一次有效时间仍可用。 */
    }
    return lastTime
  }
  const settle = async (outcome: ToolInvocationOutcome) => {
    const previous = active
    const commit = prepareToolResultCommit({
      ...previous,
      ...outcome,
      intent,
      revision: crypto.randomUUID(),
      updatedAt: observedAt(),
    } as Terminal)
    const result = commit.confirm(
      // 参数校验前的失败也按原主体结算，写入独立于调用取消。
      await attempt(() =>
        ledger.settle(previous, commit.snapshot, liveContext),
      ),
    )
    if (result.status === 'recorded')
      observeOperation(
        deps.observability,
        trace,
        'tool/commit',
        result.snapshot.status,
        result.snapshot.updatedAt,
        result.snapshot.error !== null,
      )
    return result
  }
  const fail = (code: keyof typeof messages) =>
    settle(localFailure(executorError(code)))

  // 工具注册超时计入接纳、参数变换和审批等待。
  let descriptor: ToolDescriptor | undefined
  let preparationUnavailable = false
  try {
    if (!toolSignalAborted(signal)) {
      const scope: unknown = deps.resolveScope(
        liveContext,
        invocation.origin,
        invocation.reference,
      )
      if (scope instanceof Promise)
        requireSynchronousCompletion(scope, () => {})
      if (scope !== undefined)
        descriptor = registry.resolve(
          identity(scope),
          invocation.reference,
        )?.descriptor
      deadlineAt = effectiveToolDeadline(
        invocation,
        startedAt,
        descriptor?.timeoutMs ?? Infinity,
      )
      // 无 Turn 截止时间且固定注册不可用时，没有工具期限可调度。
      if (deadlineAt !== Number.MAX_SAFE_INTEGER) owner.schedule(deadlineAt)
    }
  } catch {
    preparationUnavailable = true
  }

  const admission = await attempt(() =>
    ledger.admit(initial, liveContext, signal),
  )
  if (!confirmedToolWrite(initial, admission)) {
    if (captureWriteConfirmation(admission)?.status === 'rolled-back')
      throw new DuplicateToolInvocationError()
    return uncertain(executorError('admission-unconfirmed'))
  }
  emit({ type: 'snapshot', snapshot: initial })

  async function prepare(registered: ToolDescriptor) {
    if (argumentsSnapshot.status !== 'captured')
      return fail(
        argumentsSnapshot.status === 'too-large'
          ? 'arguments-too-large'
          : 'invalid-arguments',
      )
    const args = argumentsSnapshot.value

    let finalArguments: unknown = args
    try {
      if (deps.transformArguments) {
        finalArguments = await deps.transformArguments(registered, args, signal)
      }
      if (owner.hooks) {
        const candidate = captureToolJson(
          finalArguments,
          invocation.limits.maxArgumentsBytes,
        )
        if (candidate.status !== 'captured') throw new Error('Hook 输入无效')
        finalArguments = await owner.hooks.transform(
          registered,
          candidate.value,
          signal,
          invocation.limits.maxArgumentsBytes,
        )
      }
    } catch {
      return settle(
        stopped() ?? localFailure(executorError('argument-hook-failed')),
      )
    }
    let stop = stopped()
    if (stop) return settle(stop)
    // 两种 Turn 来源的上下文已同原来源逐字段核对，独立入口只含通用上下文。
    const request = Object.freeze({
      ...invocation.origin,
      invocationId: original.invocationId,
      tool: original.tool,
      context: liveContext,
      limits: invocation.limits,
      deadlineAt,
      arguments: args,
      signal,
    }) as ToolExecutionRequest
    const preparation = prepareToolIntent({
      registry,
      scopeId: registered.scopeId,
      request,
      finalArguments,
      startedAt,
      now,
      resolveAction: deps.resolveAction,
    })
    if (!preparation.ok)
      return settle(stopped() ?? localFailure(preparation.error))
    const preparedIntent = preparation.intent
    intent = preparedIntent
    // 固定输出约束是本次接纳条件，在 Policy 和一次性审批之前核对。
    if (!prepareToolSchema(preparedIntent.descriptor.outputSchema, 'output').ok)
      return fail('invalid-output-schema')

    const policyRequest = Object.freeze({
      source: request.source,
      context: request.context,
      intent: preparedIntent,
      signal,
    }) as ToolPolicyEvaluationRequest
    const evaluated = await attempt(() => policy.evaluate(policyRequest))
    stop = stopped()
    if (stop) return settle(stop)
    let evaluation: ToolPolicyDecision
    try {
      evaluation = captureEvaluation(evaluated, preparedIntent)
    } catch {
      return fail('policy-unavailable')
    }
    if (evaluation.decision === 'deny') return fail('policy-denied')
    return { policyRequest, evaluation, preparedIntent }
  }

  async function approve(
    proposed: ToolInvocationIntent,
    evaluation: ToolPolicyDispatchRequest['evaluation'],
  ) {
    if (evaluation.decision === 'allow')
      return { pending: null, approval: null }
    if (proposed.origin.source === 'external-mcp')
      return fail('approval-unavailable')
    const requestedAt = now()
    if (requestedAt >= evaluation.approval.expiresAt)
      return fail('deadline-exceeded')
    const pending = makePending(proposed, evaluation, requestedAt)
    // 审批有效期控制本次审批等待，派发边界另复核有效期。
    const expiry = new AbortController()
    if (pending.expiresAt < deadlineAt)
      owner.schedule(pending.expiresAt, () => expiry.abort())
    const waiting = fuseToolSignals(signal, expiry.signal)
    const approvalStopped = () =>
      toolSignalAborted(expiry.signal) || now() >= pending.expiresAt
        ? localFailure(executorError('deadline-exceeded'))
        : stopped()
    try {
      const beforeRequest = approvalStopped()
      if (beforeRequest) return settle(beforeRequest)
      const next = Object.freeze({
        approval: pending,
        snapshot: Object.freeze({
          ...initial,
          intent: proposed,
          revision: crypto.randomUUID(),
          updatedAt: requestedAt,
        }),
      })
      const requested = await attempt(() =>
        ledger.requestApproval(initial, next, waiting.signal),
      )
      if (!confirmedToolWrite(next, requested))
        return uncertain(executorError('approval-commit-unconfirmed'))
      active = next.snapshot
      emit({ type: 'approval-required', approval: pending })
      let stop = approvalStopped()
      if (stop) return settle(stop)
      const caller = Object.freeze({
        type: 'internal' as const,
        hostEpoch: proposed.context.hostEpoch,
        principal: proposed.context.principal,
      })
      const approved = await attempt(() =>
        deps.waitForApproval(pending, waiting.signal, caller),
      )
      stop = approvalStopped()
      if (stop) return settle(stop)
      const decision = captureApprovalDecision(approved, pending, now())
      if (!decision) return fail('approval-unavailable')
      if (decision.decision === 'reject') return fail('approval-rejected')
      return {
        pending,
        approval: Object.freeze({
          consumptionId: crypto.randomUUID(),
          decision: Object.freeze({ ...decision, decision: decision.decision }),
          intentRevision: proposed.revision,
          consumedAt: lastTime,
        }),
      }
    } finally {
      waiting.dispose()
    }
  }

  async function recordDispatch(authorized: Authorized) {
    const next: Dispatched = Object.freeze({
      ...authorized,
      status: 'dispatched',
      revision: crypto.randomUUID(),
      updatedAt: observedAt(),
    })
    const result = await attempt(() => ledger.recordDispatch(authorized, next))
    if (!confirmedToolWrite(next, result)) return
    active = next
    emit({ type: 'snapshot', snapshot: next })
  }

  async function finishReport(
    report: ToolDispatchReport,
    afterDeadline = false,
  ) {
    if (report.status === 'blocked')
      return claimAttempted
        ? uncertain(report.error, 'unknown')
        : settle(
            report.error.code === 'cancelled'
              ? cancelled
              : localFailure(report.error),
          )
    const { observation } = report
    if (observation.ok) {
      const result = await settle(observation.outcome)
      if (afterDeadline && result.status === 'unconfirmed')
        throw new ToolObservationHandoffError(result)
      return result
    }

    if (active.status === 'prepared') throw new Error('缺少工具证据的原授权')
    const expected = Object.freeze({ snapshot: active, observation })
    const retained = await attempt(() => ledger.retainObservation(expected))
    const confirmed = confirmedToolWrite(expected, retained)
    const result = uncertain(
      confirmed
        ? observation.error
        : executorError('observation-commit-unconfirmed'),
      observation.dispatch,
      observation,
    )
    if (!confirmed) {
      owner.publishResult(result)
      throw new ToolObservationHandoffError(result)
    }
    return result
  }

  async function dispatchAndSettle(
    authorized: Authorized,
    request: ToolPolicyDispatchRequest,
  ) {
    const entered = Promise.withResolvers<boolean>()
    const report = dispatchTool(
      { authorized, request, deadlineSignal },
      {
        registry,
        policy,
        clock: { now },
        claimDispatch(snapshot, claimSignal) {
          claimAttempted = true
          return ledger.claimDispatch(snapshot, claimSignal)
        },
      },
      () => entered.resolve(true),
    ).finally(() => entered.resolve(false))
    if (!(await entered.promise)) return await finishReport(await report)

    // 先进入实际适配器，再独立提交进展，避免在最终 Policy 与调用之间插入异步写入。
    observeOperation(
      deps.observability,
      trace,
      'tool/dispatch',
      'dispatched',
      lastTime,
    )
    const recording = recordDispatch(authorized)
    const exit = Promise.allSettled([recording, report])
    try {
      const first = await reportBeforeDeadline(report, deadlineSignal)
      await recording
      if (first !== 'deadline') return await finishReport(first)

      const timedOut = await settle({
        status: 'indeterminate',
        dispatch: 'unknown',
        output: null,
        error: executorError('dispatch-deadline-exceeded'),
      })
      if (
        timedOut.status === 'recorded' &&
        timedOut.snapshot.status === 'indeterminate'
      )
        active = timedOut.snapshot
      owner.publishResult(timedOut)

      // 流尾已确定，晚到的明确证据只核对原调用。
      const late = await report
      if (
        late.status === 'observed' &&
        (!late.observation.ok ||
          late.observation.outcome.status !== 'indeterminate' ||
          late.observation.outcome.dispatch !== 'unknown' ||
          late.observation.outcome.output !== null)
      )
        await finishReport(late, true)
      return timedOut
    } finally {
      // 任一路异常也须继续监督已经启动的工具及派发写入。
      await exit
    }
  }

  try {
    let stop = stopped()
    if (stop) return settle(stop)
    if (preparationUnavailable) return fail('execution-unavailable')
    if (!descriptor) return fail('tool-unavailable')
    const preparation = await prepare(descriptor)
    if ('status' in preparation) return preparation
    const { policyRequest, evaluation, preparedIntent } = preparation
    stop = stopped()
    if (stop) return settle(stop)
    const approved = await approve(preparedIntent, evaluation)
    if ('status' in approved) return approved
    const { pending, approval } = approved
    stop = stopped()
    if (stop) return settle(stop)
    if (pending && lastTime >= pending.expiresAt)
      return fail('deadline-exceeded')
    const authorized: Authorized = Object.freeze({
      ...original,
      status: 'authorized',
      intent: preparedIntent,
      requestedAt: startedAt,
      updatedAt: lastTime,
      revision: crypto.randomUUID(),
      authorization: Object.freeze({
        authorizationId: crypto.randomUUID(),
        invocationId: original.invocationId,
        intentRevision: preparedIntent.revision,
        policyRevision: evaluation.policyRevision,
        scopeId: evaluation.scopeId,
        authorizedAt: lastTime,
        approval,
      }),
    })
    const prior = active
    const persisted = await attempt(() =>
      ledger.authorize(prior, authorized, evaluation, pending, signal),
    )
    if (!confirmedToolWrite(authorized, persisted))
      return uncertain(executorError('authorization-commit-unconfirmed'))
    active = authorized
    emit({ type: 'snapshot', snapshot: authorized })

    return await dispatchAndSettle(
      authorized,
      Object.freeze({
        ...policyRequest,
        evaluation,
        authorization: authorized.authorization,
      }) as ToolPolicyDispatchRequest,
    )
  } catch (error) {
    if (error instanceof ToolObservationHandoffError) throw error
    return claimAttempted
      ? uncertain(executorError('execution-unavailable'), 'unknown')
      : fail('execution-unavailable')
  }
}

/** 固定本次静态装配中的方法，保留原实例作为 this。 */
function captureDependencies(
  deps: ToolExecutorDependencies,
): ToolExecutorDependencies {
  const ledger = deps.ledger
  return {
    registry: { resolve: bindDependencyMethod(deps.registry, 'resolve') },
    clock: { now: bindDependencyMethod(deps.clock, 'now') },
    policy: {
      evaluate: bindDependencyMethod(deps.policy, 'evaluate'),
      revalidateDispatch: bindDependencyMethod(
        deps.policy,
        'revalidateDispatch',
      ),
    },
    ledger: {
      admit: bindDependencyMethod(ledger, 'admit'),
      requestApproval: bindDependencyMethod(ledger, 'requestApproval'),
      authorize: bindDependencyMethod(ledger, 'authorize'),
      claimDispatch: bindDependencyMethod(ledger, 'claimDispatch'),
      recordDispatch: bindDependencyMethod(ledger, 'recordDispatch'),
      settle: bindDependencyMethod(ledger, 'settle'),
      retainObservation: bindDependencyMethod(ledger, 'retainObservation'),
      read: bindDependencyMethod(ledger, 'read'),
    },
    scheduleDeadline: bindDependencyMethod(deps, 'scheduleDeadline'),
    resolveScope: bindDependencyMethod(deps, 'resolveScope'),
    resolveAction: bindDependencyMethod(deps, 'resolveAction'),
    waitForApproval: bindDependencyMethod(deps, 'waitForApproval'),
    ...(deps.hooks ? { hooks: deps.hooks } : {}),
    ...(deps.observability ? { observability: deps.observability } : {}),
    ...(deps.transformArguments === undefined
      ? {}
      : {
          transformArguments: bindDependencyMethod(
            deps,
            'transformArguments',
          ) as NonNullable<ToolExecutorDependencies['transformArguments']>,
        }),
    ...(deps.onSettled === undefined
      ? {}
      : {
          onSettled: bindDependencyMethod(deps, 'onSettled') as NonNullable<
            ToolExecutorDependencies['onSettled']
          >,
        }),
  }
}

/** 观察通知独立于操作和持久回执，隔离同步抛错和异步拒绝。 */
function notifyResult(
  observer: ToolExecutorDependencies['onSettled'],
  result: ToolExecutionResult,
): void {
  try {
    const returned: unknown = observer?.(result)
    void Promise.resolve(returned).catch(() => {})
  } catch {
    // 结果已确定，观察失败不进入工具管线。
  }
}

/** 沿用 Turn 的绝对期限检查。提前唤醒时释放旧句柄并重排同一到期点。 */
function toolDeadline(
  at: number,
  onDue: () => void,
  onFault: () => void,
  clock: ToolExecutorDependencies['clock'],
  schedule: ToolExecutorDependencies['scheduleDeadline'],
) {
  let release: (() => void) | undefined
  let generation = 0
  let closed = false
  let cleanupUnknown = false
  const reached = () => timestamp(clock.now()) >= at
  const releaseCurrent = () => {
    const cancel = release
    release = undefined
    generation++
    if (!cancel) return
    try {
      requireSynchronousCompletion(cancel(), () => {})
    } catch (error) {
      cleanupUnknown = true
      throw error
    }
  }
  const finish = () => {
    closed = true
    onDue()
  }
  function arm() {
    if (reached()) {
      finish()
      return
    }
    const current = generation
    let installing = true
    let synchronous = false
    const cancel = schedule(at, () => {
      if (closed || generation !== current) return
      if (installing) {
        synchronous = true
        return
      }
      try {
        if (reached()) finish()
        else {
          releaseCurrent()
          arm()
        }
      } catch {
        closed = true
        onFault()
      }
    })
    installing = false
    if (typeof cancel !== 'function') {
      closed = true
      cleanupUnknown = true
      requireSynchronousCompletion(cancel, () => {})
      throw new Error('工具期限计时器没有释放句柄')
    }
    release = cancel
    if (synchronous) {
      closed = true
      throw new Error('工具期限调度必须异步通知')
    }
  }
  return {
    arm,
    dispose() {
      closed = true
      releaseCurrent()
      if (cleanupUnknown) throw new Error('工具期限计时器的释放未确认')
    },
  }
}

/** 单次本地 owner 保留到执行、事务和清理退出。跨 owner 去重由账本保证。 */
export function createToolExecutor(
  dependencies: ToolExecutorDependencies,
): ToolExecutor {
  const deps = captureDependencies(dependencies)
  const owned = new Set<string>()
  const executor: ToolExecutor = {
    execute(request) {
      const input = captureRequest(request)
      const hooks = deps.hooks?.beginTool(input.liveContext)
      const { invocationId, signal, contextSignal } = input.invocation
      if (owned.has(invocationId)) throw new DuplicateToolInvocationError()
      const startedAt = timestamp(deps.clock.now())
      const abandon = new AbortController()
      const deadline = new AbortController()
      const channel = toolEvents(() => abandon.abort())
      let settled = false
      const publishResult = (result: ToolExecutionResult) => {
        if (settled) return
        settled = true
        channel.emit({ type: 'settled', result })
        notifyResult(deps.onSettled, result)
        // 只观察已提交的结果，异步观察收尾不阻塞工具事实和后续模型步骤。
        try {
          hooks?.observe(result)
        } catch {
          /* 观察失败保持原结算。 */
        }
      }
      const linked = fuseToolSignals(
        signal,
        contextSignal,
        abandon.signal,
        deadline.signal,
      )
      const timers: (() => void)[] = []
      const schedule = (at: number, onDue = () => deadline.abort()) => {
        const timer = toolDeadline(
          at,
          onDue,
          () => abandon.abort(),
          deps.clock,
          deps.scheduleDeadline,
        )
        timers.push(timer.dispose)
        timer.arm()
      }
      owned.add(invocationId)
      let handoffError: ToolObservationHandoffError | undefined
      const finished = Promise.resolve()
        .then(async () => {
          const result = await runInvocation(
            input,
            startedAt,
            {
              signal: linked.signal,
              deadlineSignal: deadline.signal,
              schedule,
              emit: channel.emit,
              publishResult,
              ...(hooks ? { hooks } : {}),
            },
            deps,
          )
          publishResult(result)
        })
        .catch((error: unknown) => {
          if (error instanceof DuplicateToolInvocationError) {
            channel.fail(error)
            return
          }
          channel.fail()
          if (error instanceof ToolObservationHandoffError) handoffError = error
          throw error
        })
        .finally(async () => {
          await hooks?.finished()
          let releaseFailed = false
          for (const release of timers) {
            try {
              release()
            } catch {
              releaseFailed = true
            }
          }
          linked.dispose()
          if (releaseFailed)
            throw handoffError ?? new Error('工具期限计时器的释放未确认')
          owned.delete(invocationId)
        })
      // 调用者读取原 Promise；提前退出事件流也会监督收尾拒绝。
      void finished.catch(() => {})
      return Object.freeze({ events: channel.events, finished })
    },
    async read(input) {
      const query = Object.freeze({
        caller: captureCaller(ownMember(input, 'caller')),
        invocationId: identity(ownMember(input, 'invocationId')),
        signal: ownMember(input, 'signal'),
      })
      if (toolSignalAborted(query.signal)) throw new Error('工具结果读取已取消')
      const result = await deps.ledger.read(query)
      if (toolSignalAborted(query.signal)) throw new Error('工具结果读取已取消')
      if (result === null) return null
      const copy = captureToolInvocationSnapshot(result)
      const { caller } = query
      const principal =
        caller.type === 'internal' ? caller.principal : caller.session
      if (
        copy.invocationId !== query.invocationId ||
        (copy.intent !== null &&
          (copy.intent.invocationId !== copy.invocationId ||
            copy.intent.context.principal.profileId !== principal.profileId))
      )
        throw new Error('工具账本读取范围不一致')
      return copy
    },
  }
  return Object.freeze(executor)
}

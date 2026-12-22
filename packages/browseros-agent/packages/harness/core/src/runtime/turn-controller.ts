/** Turn 的唯一运行控制者；具体服务、连接和 Driver 实例仍由外层 owner 持有。 */
import type { TurnConfigurationSnapshot } from '@browseros/harness-core-api/configuration'
import type {
  ExecutionPrincipal,
  TurnExecutionContext,
} from '@browseros/harness-core-api/execution-context'
import type { DriverExecutionTarget } from '@browseros/harness-core-api/execution-driver'
import type {
  AgentJobExecution,
  JobClaim,
} from '@browseros/harness-core-api/ports/job-execution'
import type {
  PersistedTurnAdmission,
  PersistenceEventPosition,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationIntent } from '@browseros/harness-core-api/ports/tool-executor'
import { WORKFLOW_TOOL_REQUEST_PREFIX } from '@browseros/harness-core-api/ports/workflow'
import type {
  RuntimeFacade,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type ChatTurnStartParams,
  ChatTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/chat-turn'
import type {
  ExpertTurnSelection,
  ExpertTurnStartParams,
} from '@browseros/harness-protocol/app/expert-turn'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  type Turn,
  TurnInterruptResultSchema,
  TurnSnapshotSchema,
  TurnStartParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  type WorkflowRunTarget,
  WorkflowRunTargetSchema,
} from '@browseros/harness-protocol/domain/workflow'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import {
  HarnessErrorDataSchema,
  JsonValueSchema,
} from '@browseros/harness-protocol/rpc/schema'
import type { CoreDependencies, CoreDriver } from '../core-dependencies'
import { bindDependencyMethod } from '../dependency-member'
import type { DriverRegistry } from '../drivers/driver-registry'
import { CORE_PROJECTOR_VERSION, projectEvent } from '../events/project-event'
import type { HookRegistry } from '../hooks/hook-types'
import type { CommitReconciliation } from '../persistence/commit-reconciliation'
import {
  appendLifecycleFact,
  captureWriteConfirmation,
  loadTurnProjection,
  readLifecycleBatch,
  saveTurnProjection,
} from '../persistence/projection-transaction'
import {
  createScopeRegistry,
  type ScopeRegistry,
} from '../scopes/scope-registry'
import { canTransitionTurnStatus } from '../state/turn-state'
import { requireSynchronousCompletion } from '../synchronous-completion'
import { activeToolDispatch } from '../tools/tool-dispatch'
import { type ChatTurnCommand, chatTurnRequest } from './chat-turn'
import { type ControlMailbox, createControlMailbox } from './control-mailbox'
import {
  type DriverProgressEvent,
  type DriverRunReport,
  type DriverRunSupervision,
  superviseDriverRun,
} from './driver-run-supervisor'
import { captureExpertTurn, type ExpertTurnCommand } from './expert-turn'
import {
  captureLocalDelegationTask,
  type LocalDelegation,
  type LocalDelegationOutcome,
  type LocalDelegationPending,
  type LocalDelegationReceipt,
  type LocalDelegationTask,
  rejectLocalDelegation,
} from './local-delegation'
import {
  DELEGATE_AGENT,
  missingDelegationResults,
  recordLocalDelegationResult,
} from './local-delegation-result'
import { observeTurnFact } from './observations'
import { captureToolTask, type ToolTaskExecution } from './tool-task'
import type {
  BrowserTurnSelection,
  TurnAdmission,
  TurnAdmissionOutcome,
  TurnAdmissionPending,
} from './turn-admission'
import { planTurnSettlement } from './turn-settlement'

/** 接纳后的当前派发检查；不能只沿用接纳时的授权版本。 */
export interface TurnDispatchCheck {
  readonly context: TurnExecutionContext
  readonly configuration: TurnConfigurationSnapshot
}

/** 退出报告以外的领域收尾核对；未知调用须已在权威账本保存，不要求把未知伪造成失败。 */
export interface TurnSettlementCheck {
  readonly target: DriverExecutionTarget
  readonly dispatched: boolean
  readonly report: DriverRunReport | null
}

/** 仅此模块实际消费的可信接线；无默认放行，不强迫 FakeDriver 构造模型或工具服务。 */
export type TurnControllerDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'callerAccess' | 'persistence' | 'clock'
> & {
  readonly observability?: CoreDependencies['observability']
  readonly admission: TurnAdmission
  readonly reconciliation: CommitReconciliation
  readonly localDelegation?: LocalDelegation
  readonly driverRegistry: DriverRegistry
  /** Host 可共享同一注册表供策略点查。Controller 只持有登记能力。 */
  readonly scopeRegistry?: Pick<ScopeRegistry, 'register'>
  /** 与 Executor 共用；接纳开始固定集合，原 Turn 完全退出后释放租约。 */
  readonly hooks?: HookRegistry
  /** 独立于 Turn signal 和 Client 权限的当前 owner 写范围，Storage 仍执行最终授权。 */
  readonly resolveOwnerScope: (
    target: DriverExecutionTarget,
  ) => Promise<Extract<PersistenceScope, { access: 'write' }>>
  readonly authorizeDispatch: (
    check: TurnDispatchCheck,
  ) => Promise<RuntimeResult<null>>
  readonly verifySettlement: (
    check: TurnSettlementCheck,
  ) => Promise<RuntimeResult<null>>
  /** 缺少此接线就拒绝等待声明；恢复 running 也须证明原等待已经解除。 */
  readonly verifyWait?: (
    target: DriverExecutionTarget,
    status: DriverProgressEvent & { type: 'status' },
  ) => Promise<RuntimeResult<null>>
  /** 计时器属于本轮 owner；取消函数必须同步且幂等，不能用墙钟提供事件排序。 */
  readonly scheduleDeadline: (
    deadlineAt: number,
    onDue: () => void,
  ) => () => void
  readonly limits: {
    /** 每轮已运行及排队的短控制操作总上限，满时明确拒绝而不隐藏等待。 */
    readonly maxControlTasks: number
    readonly maxOwnedTurns: number
    readonly maxAssistantItems: number
    readonly maxAssistantTextLength: number
  }
}

/** 有界 owner 观察，不把原始错误、完整输入或执行上下文暴露给 Client。 */
export interface TurnControllerObservation {
  readonly target: DriverExecutionTarget
  readonly dispatched: boolean
  readonly commitPending: boolean
  readonly exitPending: boolean
  readonly controlPending: boolean
  readonly settlementBlocked: boolean
  readonly indeterminateInvocationIds: readonly string[]
}

/** owner 留给 boot/CoreOwner；等待取消只结束本次观察，不抛弃原运行句柄。 */
export interface TurnControllerOwner {
  readonly agentJobs: AgentJobExecution
  readonly toolTasks: ToolTaskExecution
  /** 只供已核权的 Host 入口使用，不对公共运行门面开放。 */
  readonly startChatTurn: (
    principal: ExecutionPrincipal,
    params: ChatTurnStartParams,
    isCurrent: ChatTurnCommand['isCurrent'],
  ) => ReturnType<RuntimeFacade['startTurn']>
  readonly startExpertTurn: (
    principal: ExecutionPrincipal,
    params: ExpertTurnStartParams,
    isCurrent: (selection: ExpertTurnSelection) => boolean,
  ) => ReturnType<RuntimeFacade['startTurn']>
  readonly startBrowserTurn: (
    principal: ExecutionPrincipal,
    params: Parameters<RuntimeFacade['startTurn']>[1],
    selection: BrowserTurnSelection,
  ) => ReturnType<RuntimeFacade['startTurn']>
  /** 实际构造时固定的 Host 标签，供 Core owner 在任何停止操作前核对。 */
  readonly hostEpoch: CoreDependencies['hostEpoch']
  readonly stop: () => void
  readonly inspect: () => readonly TurnControllerObservation[]
  readonly pendingAdmissions: () => readonly TurnAdmissionPending[]
  readonly admitLocalDelegation: (
    intent: ToolInvocationIntent,
    task: LocalDelegationTask,
  ) => Promise<LocalDelegationOutcome>
  /** 只供原产品工具等待已接纳的独立子执行。 */
  readonly collectLocalDelegation: (
    intent: ToolInvocationIntent,
    receipt: LocalDelegationReceipt,
  ) => ReturnType<typeof recordLocalDelegationResult>
  readonly wait: (
    options?: RuntimeReadOptions,
  ) => Promise<TurnControllerWaitReport>
  /** 只确认原批次正面证据；没有观察到事件不能改判回滚或重跑。 */
  readonly reconcileCommit: (target: DriverExecutionTarget) => Promise<boolean>
  /** 明确发起新的收尾核对；不重跑旧事务回调，也不恢复 Driver。 */
  readonly retrySettlement: (target: DriverExecutionTarget) => Promise<void>
  /** 复用既有只读核对；确认接纳后仍交恢复流程处理，绝不重新派发。 */
  readonly reconcileAdmission: (
    pending: TurnAdmissionPending,
    options?: RuntimeReadOptions,
  ) => ReturnType<CommitReconciliation['reconcileTurnAdmission']>
}

/** 等待完成仍可能有未决记录；Host 必须同时检查接纳定位、执行与准备中的请求。 */
export interface TurnControllerWaitReport {
  readonly accepting: boolean
  readonly preparing: number
  readonly executions: readonly TurnControllerObservation[]
  readonly admissions: readonly TurnAdmissionPending[]
}

/** facade 不含关闭、仓储、Driver 或恢复入口。 */
export interface TurnController {
  readonly facade: Pick<
    RuntimeFacade,
    'startTurn' | 'readTurn' | 'interruptTurn'
  >
  readonly owner: TurnControllerOwner
}

/** 已尝试的一个原子批次；没有完整批次时，只能继续保留未决定位。 */
interface PendingWrite {
  readonly events: HarnessLifecycleEvent[]
  complete: boolean
}

/** 每个已接纳 Turn 一个 owner；短控制队列不等待 Driver、网络或退出屏障。 */
interface OwnedTurn {
  readonly job?: JobClaim | undefined
  readonly toolTask?: ReturnType<typeof captureToolTask>['input'] | undefined
  readonly workflow?: WorkflowRunTarget | undefined
  readonly target: DriverExecutionTarget
  readonly admission: PersistedTurnAdmission
  readonly context: TurnExecutionContext
  readonly abort: AbortController
  driver: CoreDriver | null
  supervision: DriverRunSupervision | null
  report: DriverRunReport | null
  work: Promise<void>
  /** 整个收尾核对/提交共用一个任务，不能只监督其邮箱内的短事务。 */
  settlement: Promise<void> | null
  readonly unconfirmedTimerReturns: unknown[]
  readonly unconfirmedScopeReturns: unknown[]
  disposeScope: (() => void) | null
  readonly releaseHooks: (() => void) | undefined
  readonly parent?: OwnedTurn | undefined
  releaseParent?: (() => void) | undefined
  readonly mailbox: ControlMailbox
  interrupt: Promise<void> | null
  interruptPending: boolean
  cancellation: Promise<ReturnType<typeof TurnSnapshotSchema.parse>> | null
  cancelTimer: (() => void) | null
  cancelRequested: boolean
  faulted: boolean
  dispatched: boolean
  executeFailed: boolean
  launchEnded: boolean
  blocked: boolean
  pending: PendingWrite | null
}

type UndispatchedAdmission = {
  readonly pending: TurnAdmissionPending
  readonly candidate: NonNullable<
    Extract<TurnAdmissionOutcome, { status: 'unconfirmed' }>['settlement']
  >
  readonly abort: AbortController
  entry?: OwnedTurn
  work?: Promise<void> | undefined
}

/** 只冻结自有 JSON，不冻结 signal、Promise、Driver 或异常。 */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** 先校验原始对象图，再捕获稳定数据，避免 getter 或别名被复制清洗。 */
function copy<T>(value: T): T {
  JsonValueSchema.parse(value)
  return freeze(structuredClone(value))
}

/** DTO 经窄 Schema 捕获后按完整值比较；不以部分 ID 猜测身份。 */
function same(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  )
    return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const names = Object.keys(left)
  const other = Object.keys(right)
  return (
    names.length === other.length &&
    names.every(
      (name) =>
        Object.hasOwn(right, name) &&
        same(
          Object.getOwnPropertyDescriptor(left, name)?.value,
          Object.getOwnPropertyDescriptor(right, name)?.value,
        ),
    )
  )
}

/** JSON 元组键避免 Profile/Thread/Turn 字符串拼接碰撞。 */
function key(target: DriverExecutionTarget) {
  return JSON.stringify([
    target.principal.profileId,
    target.execution.threadId,
    target.execution.turnId,
  ])
}

/** 失败只给脱敏业务说明，内部 cause 不进入 wire DTO。 */
function unavailable(
  code:
    | 'HOST_UNAVAILABLE'
    | 'RESULT_INDETERMINATE'
    | 'STALE_RESOURCE'
    | 'CAPABILITY_UNSUPPORTED',
  message: string,
): Extract<RuntimeResult<never>, { ok: false }> {
  return freeze({
    ok: false,
    error: { message, data: { code, retryable: false } },
  })
}

/** 所有时间/容量都使用安全整数；墙钟倒退由具体事实字段单独收紧。 */
function integer(value: number, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new Error('Controller 时间或容量必须为安全整数')
  return value
}

/** 接纳定位保留原尝试身份；键不依赖对象字段的插入顺序。 */
function admissionKey(pending: TurnAdmissionPending) {
  return JSON.stringify([
    pending.hostEpoch,
    pending.principal.profileId,
    pending.principal.subjectId,
    pending.request.threadId,
    pending.request.clientRequestId,
    pending.proposedExecution.turnId,
    pending.proposedExecution.agentInstanceId,
  ])
}

/** 强制接线也要明确返回 null 成功值，错误摘要不能夹带非 JSON 或未知字段。 */
function allowed(result: RuntimeResult<null>) {
  JsonValueSchema.parse(result)
  const names = Object.keys(result)
  if (names.length !== 2 || !names.includes('ok'))
    throw new Error('可信核对必须明确返回结果')
  if (result.ok === true && names.includes('value') && result.value === null)
    return true
  if (result.ok !== false || !names.includes('error'))
    throw new Error('可信核对成功值必须为 null')
  if (
    typeof result.error.message !== 'string' ||
    !result.error.message ||
    Object.keys(result.error).length !== 2
  )
    throw new Error('可信核对错误摘要无效')
  HarnessErrorDataSchema.parse(result.error.data)
  return false
}

/** 原生查询信号单独捕获；不执行选项 getter，也不把活句柄做 JSON 复制。 */
function readOptions(
  input?: RuntimeReadOptions,
): RuntimeReadOptions | undefined {
  if (input === undefined) return undefined
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Turn 读取选项必须为普通对象')
  const names = Reflect.ownKeys(input)
  if (names.length === 0) return Object.freeze({})
  const signal = Object.getOwnPropertyDescriptor(input, 'signal')
  if (
    names.length !== 1 ||
    names[0] !== 'signal' ||
    !signal?.enumerable ||
    !Object.hasOwn(signal, 'value') ||
    !(signal.value instanceof AbortSignal)
  )
    throw new Error('Turn 读取选项只接受原生 signal')
  return Object.freeze({ signal: signal.value })
}

/** 验证并返回当前检查点中的精确 Turn。 */
function turnOf(state: ThreadProjectionCheckpoint, entry: OwnedTurn) {
  const turn = state.turns.find(
    (value) => value.turnId === entry.target.execution.turnId,
  )
  if (
    !turn ||
    turn.clientRequestId !== entry.admission.request.clientRequestId ||
    turn.acceptedSeq !== entry.admission.receipt.acceptedSeq ||
    turn.threadId !== entry.target.execution.threadId ||
    turn.driver !== entry.admission.configuration.driver.kind
  )
    throw new Error('Controller 当前 Turn 与原接纳不一致')
  return turn
}

/** Controller 只构造非终态；终态由结算规划生成，真实等待依据仍由可信接线核对。 */
function statusFact(turn: Turn, status: Turn['status'], now: number): Turn {
  if (isTerminalTurnStatus(status)) throw new Error('终态必须经过结算规划')
  if (!canTransitionTurnStatus(turn.status, status))
    throw new Error('Controller 拒绝非法 Turn 迁移')
  return {
    ...turn,
    status,
    startedAt:
      status === 'running' && turn.startedAt === null
        ? Math.max(now, turn.createdAt)
        : turn.startedAt,
    completedAt: null,
    error: null,
  }
}

/** 已有助手只允许本轮追加与收敛，不把公共摘要当作模型历史。 */
function assistantOf(
  state: ThreadProjectionCheckpoint,
  entry: OwnedTurn,
  itemId: string,
) {
  const item = state.items.find((value) => value.itemId === itemId)
  if (
    !item ||
    item.turnId !== entry.target.execution.turnId ||
    item.payload.type !== 'assistant_message' ||
    item.payload.status !== 'in_progress'
  )
    throw new Error('助手进展必须对应本轮未收敛 Item')
  return { ...item, payload: item.payload }
}

/** 核对原接纳的完整执行绑定，再把运行资源移交给唯一 owner。 */
function assertAdmissionTransfer(
  accepted: PersistedTurnAdmission,
  context: TurnExecutionContext,
  target: DriverExecutionTarget,
  hostEpoch: string,
  signal: AbortSignal,
) {
  if (
    context.signal !== signal ||
    target.hostEpoch !== hostEpoch ||
    target.execution.threadId !== accepted.receipt.threadId ||
    target.execution.turnId !== accepted.receipt.turnId ||
    target.principal.profileId !== accepted.configuration.profileId ||
    !same(accepted.context.execution, target.execution) ||
    !same(accepted.context.principal, target.principal)
  )
    throw new Error('Controller 接纳移交身份不一致')
}

/** 同一读取事务中的原执行、线程水位与活动槽一致性。已核对的线程可直接借用。 */
export async function readBoundTurn(
  view: PersistenceReadView,
  scope: PersistenceScope,
  params: { readonly threadId: string; readonly turnId: string },
  knownThread?: ThreadSnapshot,
) {
  if (view.projectorVersion !== CORE_PROJECTOR_VERSION)
    throw new Error('不支持 Controller 查询投影版本')
  const value = await view.turns.read(params.threadId, params.turnId)
  if (value === null) return unavailable('STALE_RESOURCE', '目标 Turn 不存在')
  const snapshot = TurnSnapshotSchema.parse(value)
  const thread =
    knownThread ??
    ThreadSnapshotSchema.parse(await view.threads.read(params.threadId))
  if (
    snapshot.turn.threadId !== params.threadId ||
    snapshot.turn.turnId !== params.turnId ||
    thread.thread.threadId !== params.threadId ||
    thread.thread.profileId !== scope.principal.profileId ||
    snapshot.throughSeq !== thread.throughSeq
  )
    throw new Error('Controller 查询范围或快照边界不一致')
  const active = thread.activeTurnId === snapshot.turn.turnId
  if (active === isTerminalTurnStatus(snapshot.turn.status))
    throw new Error('Controller 查询活跃槽位与 Turn 状态不一致')
  return freeze({ ok: true as const, value: snapshot })
}

/** 构造后只借用注入端口；停止 Controller 不关闭共享 Driver、观察后端或 Storage。 */
export function createTurnController(
  dependencies: TurnControllerDependencies,
): TurnController {
  const {
    hostEpoch,
    callerAccess,
    persistence,
    clock,
    admission,
    reconciliation,
    driverRegistry,
    resolveOwnerScope,
    authorizeDispatch,
    verifySettlement,
    verifyWait,
    scheduleDeadline,
  } = dependencies
  const limits = copy(dependencies.limits)
  const hookRegistry = dependencies.hooks
  if (hookRegistry && hookRegistry.hostEpoch !== hostEpoch)
    throw new Error('HookRegistry 属于其他 Host')
  if (Object.keys(limits).length !== 4)
    throw new Error('Controller 容量字段不匹配')
  integer(limits.maxControlTasks, 1)
  integer(limits.maxOwnedTurns, 1)
  integer(limits.maxAssistantItems, 1)
  integer(limits.maxAssistantTextLength, 1)
  for (const value of Object.values(limits)) integer(value, 1)
  if (!hostEpoch || callerAccess.hostEpoch !== hostEpoch)
    throw new Error('Controller Host 与访问解析器不一致')
  const registerScope = bindDependencyMethod(
    dependencies.scopeRegistry ?? createScopeRegistry(hostEpoch),
    'register',
  )
  const owned = new Map<string, OwnedTurn>()
  const preparing = new Set<AbortController>()
  // 满执行容量时仍允许有限原请求查询；此集合不授予新接纳名额。
  const replaying = new Set<AbortController>()
  const preparations = new Set<Promise<unknown>>()
  const admissions = new Map<string, TurnAdmissionPending>()
  const undispatched = new Map<string, UndispatchedAdmission>()
  const delegationTasks = new Map<
    string,
    { parent: OwnedTurn | undefined; task: Promise<LocalDelegationOutcome> }
  >()
  const unknownDelegations = new Map<string, LocalDelegationPending>()
  const delegationParents = new WeakSet<OwnedTurn>()
  let accepting = true

  /** 不使用已经取消的 Turn signal 做收尾写入；可由可信 owner 主体代为记账。 */
  async function ownerScope(target: DriverExecutionTarget) {
    const scope = copy(await resolveOwnerScope(target))
    if (
      scope.access !== 'write' ||
      scope.hostEpoch !== hostEpoch ||
      scope.principal.profileId !== target.principal.profileId ||
      !scope.principal.subjectId ||
      !scope.authorization.scopeId ||
      !scope.authorization.policyRevision
    )
      throw new Error('Controller 收尾范围必须绑定当前 Host 与目标 Profile')
    return scope
  }

  /** 每条队列只串行短事务；失败仍让后续取消/结算有机会保存真实事实。 */
  function serial<T>(entry: OwnedTurn, work: () => Promise<T>): Promise<T> {
    return entry.mailbox.submit(work)
  }

  /** 写确认和原批次核对共用提交边界，此时仍持有接纳时固定的 Hook 租约。 */
  function notifyTurnHook(entry: OwnedTurn, event: HarnessLifecycleEvent) {
    if (event.type === 'turn/started' || event.type === 'turn/settled')
      hookRegistry?.observeTurn(entry.context, event)
  }

  /** 一个写回调最多运行一次；未知提交保留原批次，不能自动重跑。 */
  async function mutate(
    entry: OwnedTurn,
    change: (
      state: ThreadProjectionCheckpoint,
      append: (
        create: (
          position: PersistenceEventPosition,
          state: ThreadProjectionCheckpoint,
        ) => HarnessLifecycleEvent,
      ) => Promise<void>,
      tx: PersistenceTransaction,
    ) => Promise<void>,
    priority?: 'control',
  ) {
    if (entry.pending !== null) throw new Error('Controller 须先核对未确认提交')
    const scope = await ownerScope(entry.target)
    const pending: PendingWrite = { events: [], complete: false }
    let callbacks = 0
    let decision: 'commit' | 'rollback' | null = null
    const captured: { snapshot?: ReturnType<typeof TurnSnapshotSchema.parse> } =
      {}
    let result: PersistenceWriteResult<
      ReturnType<typeof TurnSnapshotSchema.parse>
    >
    try {
      result = await persistence.write(
        scope,
        async (tx) => {
          if (++callbacks !== 1) throw new Error('Controller 事务回调不能重跑')
          if (tx.projectorVersion !== CORE_PROJECTOR_VERSION)
            throw new Error('不支持 Controller 投影版本')
          const found = await tx.threads.read(entry.target.execution.threadId)
          const thread = ThreadSnapshotSchema.parse(found)
          if (
            thread.thread.profileId !== entry.target.principal.profileId ||
            thread.thread.threadId !== entry.target.execution.threadId
          )
            throw new Error('Controller Thread 范围不一致')
          const before = await loadTurnProjection(
            tx,
            thread,
            entry.target.execution.turnId,
            () => {},
          )
          const original = turnOf(before, entry)
          let state = before
          /** 追加即用统一 projector 演算，不在此重写 Item/Thread 投影算法。 */
          const append = async (
            create: (
              position: PersistenceEventPosition,
              state: ThreadProjectionCheckpoint,
            ) => HarnessLifecycleEvent,
          ) => {
            const event = await appendLifecycleFact(
              tx,
              thread,
              state.snapshot.throughSeq,
              (position) => create(position, state),
            )
            pending.events.push(event)
            state = projectEvent(state, event)
          }
          if (!isTerminalTurnStatus(original.status)) {
            if (thread.activeTurnId !== original.turnId)
              throw new Error('Controller 活跃槽位与目标不一致')
            await change(state, append, tx)
          }
          captured.snapshot = TurnSnapshotSchema.parse({
            turn: turnOf(state, entry),
            throughSeq: state.snapshot.throughSeq,
          })
          decision = pending.events.length === 0 ? 'rollback' : 'commit'
          if (decision === 'commit') {
            await saveTurnProjection(
              tx,
              before,
              state,
              original,
              captured.snapshot.turn,
              pending.events,
            )
          }
          pending.complete = true
          return { action: decision, value: captured.snapshot }
        },
        priority ? { priority } : undefined,
      )
    } catch {
      entry.pending = pending
      throw new Error('Controller 提交确认未知')
    }
    const confirmation = captureWriteConfirmation(result)
    if (confirmation?.status === 'failed') throw confirmation.cause
    if (confirmation === null || confirmation.status === 'indeterminate') {
      entry.pending = pending
      throw new Error('Controller 提交确认未知')
    }
    if (
      callbacks !== 1 ||
      !pending.complete ||
      !captured.snapshot ||
      (confirmation.status === 'committed') !== (decision === 'commit')
    ) {
      entry.pending = pending
      throw new Error('Controller 提交确认与原回调不一致')
    }
    if (confirmation.status === 'committed') {
      for (const event of pending.events) {
        observeTurnFact(dependencies.observability, entry.context, event)
        notifyTurnHook(entry, event)
      }
    }
    return captured.snapshot
  }

  /** 只记录状态事实；开始事件只使用一次，等待恢复不能补造 started。 */
  function status(entry: OwnedTurn, value: Turn['status']) {
    return mutate(
      entry,
      async (state, append) => {
        const turn = turnOf(state, entry)
        if (
          turn.status === value ||
          (turn.status === 'cancelling' && value !== 'cancelling')
        )
          return
        if (value === 'running' && (entry.abort.signal.aborted || !accepting))
          return
        await append((position) => ({
          ...position,
          turnId: turn.turnId,
          type:
            turn.status === 'created' && value === 'running'
              ? 'turn/started'
              : 'turn/status_changed',
          payload: { turn: statusFact(turn, value, integer(clock.now())) },
        }))
      },
      value === 'cancelling' ? 'control' : undefined,
    )
  }

  /** 先取走句柄以防同步重入。释放失败保留给结算核对，仍继续取消和监督。 */
  function revokeScope(entry: OwnedTurn) {
    const dispose = entry.disposeScope
    if (!dispose) return
    entry.disposeScope = null
    try {
      requireSynchronousCompletion(dispose(), (value) =>
        entry.unconfirmedScopeReturns.push(value),
      )
    } catch {
      if (!entry.unconfirmedScopeReturns.length) entry.disposeScope = dispose
      entry.blocked = true
    }
  }

  /** 信号只关闭本轮资格；精确 interrupt 单独监督，不把 requested 当作退出。 */
  function halt(entry: OwnedTurn, cancelled: boolean) {
    const first = !entry.abort.signal.aborted
    entry.cancelRequested ||= cancelled
    entry.faulted ||= !cancelled
    revokeScope(entry)
    entry.abort.abort()
    if (first)
      void cancelFact(entry).catch(() => {
        entry.blocked = true
      })
    if (
      entry.dispatched &&
      entry.report?.exit.status !== 'fulfilled' &&
      entry.driver &&
      entry.interrupt === null
    ) {
      const driver = entry.driver
      entry.interruptPending = true
      entry.interrupt = Promise.resolve()
        .then(async () => {
          await driver.interrupt(entry.target)
        })
        .catch(() => {
          entry.blocked = true
        })
        .finally(() => {
          entry.interruptPending = false
        })
    }
  }

  /** 并发取消合并为一个短控制操作，避免重复 interrupt 请求堆积事务队列。 */
  function cancelFact(entry: OwnedTurn) {
    if (entry.cancellation) return entry.cancellation
    const task = serial(entry, () => status(entry, 'cancelling')).then(
      async (snapshot) => {
        await linkedChildren(entry, true)
        return snapshot
      },
    )
    entry.cancellation = task
    const clear = () => {
      if (entry.cancellation === task) entry.cancellation = null
    }
    void task.then(clear, clear)
    return task
  }

  /** 在取消事实提交后沿持久父索引定位，子 owner 尚在交接时由其父信号补上撤销。 */
  async function linkedChildren(entry: OwnedTurn, cancel: boolean) {
    if (!delegationParents.has(entry)) return []
    const { threadId, turnId } = entry.target.execution
    const scope = await ownerScope(entry.target)
    const edges = await persistence.read(
      scope,
      (view) =>
        view.delegations?.children(threadId, turnId, true) ??
        Promise.resolve([]),
      { priority: 'control' },
    )
    return edges.map((edge) => {
      if (!same(edge.parent, entry.target.execution))
        throw new Error('持久委派父 owner 不一致')
      const child = owned.get(key({ ...entry.target, execution: edge.child }))
      if (child && child.parent !== entry)
        throw new Error('持久委派子 owner 不一致')
      if (child && cancel) halt(child, true)
      return child
    })
  }

  /** 抛错的同步释放可显式再核对；已返回异步/非 void 的原函数不能重新调用。 */
  function releaseDeadline(entry: OwnedTurn) {
    if (entry.unconfirmedTimerReturns.length)
      throw new Error('计时器释放结果尚未确认')
    if (!entry.cancelTimer) return
    const returned = entry.cancelTimer()
    entry.cancelTimer = null
    requireSynchronousCompletion(returned, (value) => {
      entry.unconfirmedTimerReturns.push(value)
    })
  }

  /** 提前唤醒或墙钟倒退须重新安排；计时器释放失败继续由原 owner 持有。 */
  function armDeadline(entry: OwnedTurn) {
    const deadline = entry.context.deadlineAt
    if (deadline === null || entry.abort.signal.aborted) return
    integer(deadline)
    if (integer(clock.now()) >= deadline) {
      halt(entry, true)
      return
    }
    let registering = true
    let synchronous = false
    entry.cancelTimer = scheduleDeadline(deadline, () => {
      if (registering) {
        synchronous = true
        return
      }
      if (owned.get(key(entry.target)) !== entry) return
      try {
        releaseDeadline(entry)
        armDeadline(entry)
      } catch {
        entry.blocked = true
        halt(entry, false)
      }
    })
    registering = false
    if (synchronous || typeof entry.cancelTimer !== 'function')
      throw new Error('期限调度必须返回同步释放函数，且异步通知')
  }

  /** 进展回调不等待整轮退出；未知提交让监督器继续排空但停止交付。 */
  async function progress(entry: OwnedTurn, event: DriverProgressEvent) {
    if (event.type === 'status') {
      // 已关闭资格的迟到状态不能恢复执行，也无需重新取得等待许可。
      if (entry.abort.signal.aborted) return
      if (event.status !== 'running') {
        if (!verifyWait || !allowed(await verifyWait(entry.target, event)))
          throw new Error('等待状态缺少可信依据')
      } else {
        // 从等待恢复 running 也交给可信 owner 核对，首次 running 同态无需新许可。
        const scope = await ownerScope(entry.target)
        const current = await persistence.read(scope, (view) =>
          view.turns.read(
            entry.target.execution.threadId,
            entry.target.execution.turnId,
          ),
        )
        if (
          current?.turn.status.startsWith('waiting_') &&
          (!verifyWait || !allowed(await verifyWait(entry.target, event)))
        )
          throw new Error('恢复运行缺少等待解除依据')
      }
      await serial(entry, () => status(entry, event.status))
      return
    }
    await serial(entry, () =>
      mutate(entry, async (state, append) => {
        const now = integer(clock.now())
        const turnId = entry.target.execution.turnId
        const items = state.items.filter(
          (item) =>
            item.turnId === turnId && item.payload.type === 'assistant_message',
        )
        if (event.type === 'assistant/started') {
          if (
            items.length >= limits.maxAssistantItems ||
            state.items.some((item) => item.itemId === event.itemId)
          )
            throw new Error('助手 Item 身份重复或容量已满')
          await append((position) => ({
            ...position,
            turnId,
            itemId: event.itemId,
            type: 'item/created',
            payload: {
              item: {
                profileId: position.profileId,
                threadId: position.threadId,
                turnId,
                itemId: event.itemId,
                createdSeq: position.seq,
                lastSeq: position.seq,
                createdAt: Math.max(now, turnOf(state, entry).createdAt),
                updatedAt: Math.max(now, turnOf(state, entry).createdAt),
                payload: {
                  type: 'assistant_message',
                  status: 'in_progress',
                  text: '',
                },
              },
            },
          }))
          return
        }
        const item = assistantOf(state, entry, event.itemId)
        if (event.type === 'assistant/text-delta') {
          const length = items.reduce(
            (sum, value) =>
              sum +
              (value.payload.type === 'assistant_message'
                ? value.payload.text.length
                : 0),
            event.delta.length,
          )
          if (
            !Number.isSafeInteger(length) ||
            length > limits.maxAssistantTextLength
          )
            throw new Error('助手文本超出本轮容量')
          await append((position) => ({
            ...position,
            turnId,
            itemId: item.itemId,
            type: 'item/text_delta',
            payload: {
              previousSeq: item.lastSeq,
              textOffset: item.payload.text.length,
              delta: event.delta,
            },
          }))
        } else {
          if (event.message.text !== item.payload.text)
            throw new Error('助手完成内容与已提交追加不一致')
          await append((position) => ({
            ...position,
            turnId,
            itemId: item.itemId,
            type: 'item/completed',
            payload: {
              item: {
                ...item,
                lastSeq: position.seq,
                updatedAt: Math.max(now, item.updatedAt),
                payload: event.message,
              },
            },
          }))
        }
      }),
    )
  }

  /** 结算须先解除计时器并核对领域事实；退出失败或提交未知时保持 owner 和活跃槽位。 */
  function settle(entry: OwnedTurn): Promise<void> {
    if (entry.settlement) return entry.settlement
    const task = Promise.resolve().then(() => performSettlement(entry))
    entry.settlement = task
    const clear = () => {
      if (entry.settlement === task) entry.settlement = null
    }
    // 失败保留 owner，后续只允许显式新核对；并发调用共享原 Promise，不启动第二个 verifier。
    void task.then(clear, () => {
      entry.blocked = true
      clear()
    })
    return task
  }

  async function performSettlement(entry: OwnedTurn) {
    if (
      entry.pending ||
      !entry.launchEnded ||
      (entry.dispatched &&
        !entry.executeFailed &&
        entry.report?.exit.status !== 'fulfilled')
    )
      return
    await entry.interrupt
    if (delegationParents.has(entry)) {
      await Promise.allSettled(
        [...delegationTasks.values()]
          .filter((pending) => pending.parent === entry)
          .map((pending) => pending.task),
      )
      const children = await linkedChildren(
        entry,
        entry.cancelRequested || entry.faulted,
      )
      await Promise.all(children.map((child) => child?.work))
      if ((await linkedChildren(entry, false)).length > 0) {
        entry.blocked = true
        return
      }
    }
    revokeScope(entry)
    releaseDeadline(entry)
    if (entry.disposeScope || entry.unconfirmedScopeReturns.length)
      throw new Error('本轮作用域释放尚未确认')
    const permission = await verifySettlement(
      Object.freeze({
        target: entry.target,
        dispatched: entry.dispatched,
        report: entry.report,
      }),
    )
    if (!allowed(permission)) {
      entry.blocked = true
      return
    }
    const snapshot = await serial(entry, () =>
      mutate(
        entry,
        async (state, append, tx) => {
          const delegated = delegationParents.has(entry)
            ? await missingDelegationResults(
                tx,
                entry.target.execution,
                () => {},
              )
            : []
          for (const fact of delegated) await append(fact)
          const plan = planTurnSettlement({
            scope: {
              profileId: state.snapshot.thread.profileId,
              threadId: state.snapshot.thread.threadId,
            },
            snapshot: {
              turn: turnOf(state, entry),
              throughSeq: state.snapshot.throughSeq + delegated.length,
            },
            items: state.items,
            report: entry.report,
            cancelRequested: entry.cancelRequested,
            faulted: entry.faulted,
          })
          // 工厂不持有事务或 Clock；位置仍由 Storage 分配并由统一 projector 验证。
          for (const fact of plan.facts) {
            await append((position) => fact(position, integer(clock.now())))
          }
        },
        entry.cancelRequested ? 'control' : undefined,
      ),
    )
    if (!isTerminalTurnStatus(snapshot.turn.status))
      throw new Error('Controller 结算未得到终态')
    // 终态已确认后才封闭此轮邮箱；Controller.stop 期间仍允许保存取消/收尾事实。
    entry.mailbox.close()
    // 仍持有已接纳的短操作直到退出，避免终态后立即删 owner 而丢弃在途读取/核对。
    await entry.mailbox.idle()
    entry.releaseHooks?.()
    entry.releaseParent?.()
    owned.delete(key(entry.target))
  }

  /** 两个文本分支保持原契约配对；实例 dispose 永不进入此单轮路径。 */
  function execute(entry: OwnedTurn) {
    const configuration = entry.admission.configuration
    const driver = entry.driver
    const input = {
      type: 'turn' as const,
      input: entry.admission.request.input,
    }
    entry.dispatched = true
    if (
      driver?.kind === 'native-loop' &&
      configuration.driver.kind === 'native-loop'
    )
      return driver.execute({
        kind: 'native-loop',
        context: entry.context,
        configuration: { ...configuration, driver: configuration.driver },
        input,
      })
    if (driver?.kind === 'acp' && configuration.driver.kind === 'acp')
      return driver.execute({
        kind: 'acp',
        context: entry.context,
        configuration: { ...configuration, driver: configuration.driver },
        input,
      })
    if (
      driver?.kind === 'tool-task' &&
      configuration.driver.kind === 'tool-task' &&
      entry.toolTask !== undefined
    )
      return driver.execute({
        kind: 'tool-task',
        context: entry.context,
        configuration: { ...configuration, driver: configuration.driver },
        input: entry.toolTask,
      })
    throw new Error('Turn 与已接纳的 Driver 或输入不匹配')
  }

  /** 每次 await 后重查本轮资格，取消与关闭不能被晚到的授权结果覆盖。 */
  function eligible(entry: OwnedTurn) {
    return (
      !entry.abort.signal.aborted &&
      accepting &&
      (!entry.parent || currentParent(entry.parent))
    )
  }

  function currentParent(entry: OwnedTurn) {
    return (
      owned.get(key(entry.target)) === entry &&
      entry.dispatched &&
      entry.disposeScope !== null &&
      !entry.abort.signal.aborted &&
      !entry.launchEnded
    )
  }

  /** 登记及实际调用各自核对期限，同步 Host 回调也可能耗时或停止 Controller。 */
  function withinDispatchWindow(entry: OwnedTurn) {
    if (!eligible(entry)) return false
    const deadline = entry.context.deadlineAt
    if (deadline !== null && integer(clock.now()) >= deadline) {
      halt(entry, true)
      return false
    }
    return eligible(entry)
  }

  async function jobCanDispatch(entry: OwnedTurn, claim: JobClaim) {
    const scope = await ownerScope(entry.target)
    return persistence.read(
      scope,
      async (view) =>
        view.jobs?.canDispatch(claim, entry.target.execution.turnId),
      { priority: 'control' },
    )
  }

  async function workflowCanDispatch(
    entry: OwnedTurn,
    target: WorkflowRunTarget,
  ) {
    const scope = await ownerScope(entry.target)
    return persistence.read(
      scope,
      async (view) => {
        const record = await view.workflows?.read(target)
        return (
          record?.tool?.turnId === entry.target.execution.turnId &&
          record.tool.threadId === entry.target.execution.threadId &&
          !record.cancelRequested
        )
      },
      { priority: 'control' },
    )
  }

  function sourceDispatchCheck(entry: OwnedTurn) {
    if (entry.job) return jobCanDispatch(entry, entry.job)
    if (entry.workflow) return workflowCanDispatch(entry, entry.workflow)
    return undefined
  }

  async function parentCanDispatch(
    entry: OwnedTurn,
    parent: OwnedTurn,
    lineage: Extract<TurnExecutionContext['lineage'], { type: 'delegation' }>,
  ) {
    const scope = await ownerScope(entry.target)
    return persistence.read(
      scope,
      async (view) => {
        const edge = await view.delegations?.find(
          lineage.parentThreadId,
          lineage.parentInvocationId,
        )
        const snapshot = await view.turns.read(
          lineage.parentThreadId,
          lineage.parentTurnId,
        )
        const thread = await view.threads.read(lineage.parentThreadId)
        return (
          edge &&
          same(edge.parent, parent.target.execution) &&
          same(edge.child, entry.target.execution) &&
          snapshot?.turn.status === 'running' &&
          thread?.activeTurnId === lineage.parentTurnId
        )
      },
      { priority: 'control' },
    )
  }

  /** 启动事实确认与最终授权分别完成，不把数据库提交当作实际派发。 */
  async function dispatch(entry: OwnedTurn) {
    const configuration = entry.admission.configuration
    const selected = driverRegistry.resolve(
      configuration.driver.kind,
      configuration.driver.capabilities,
    )
    if (!selected.ok) throw new Error('固定 Driver 已不可用')
    entry.driver = selected.value
    if (!eligible(entry)) return
    const check = Object.freeze({ context: entry.context, configuration })
    if (!allowed(await authorizeDispatch(check)))
      throw new Error('当前派发授权拒绝')
    if (!eligible(entry)) return
    const started = await serial(entry, () => status(entry, 'running'))
    if (started.turn.status !== 'running' || !eligible(entry)) return
    if (!allowed(await authorizeDispatch(check)))
      throw new Error('实际派发前授权已撤回')
    const source = sourceDispatchCheck(entry)
    if (source && !(await source)) {
      halt(entry, true)
      return
    }
    const {
      parent,
      context: { lineage },
    } = entry
    if (
      parent &&
      lineage.type === 'delegation' &&
      !(await parentCanDispatch(entry, parent, lineage))
    ) {
      halt(entry, true)
      return
    }
    if (!withinDispatchWindow(entry)) return
    const registration = registerScope({
      ...entry.target,
      resourceScopeId: entry.context.resources.scopeId,
    })
    try {
      entry.disposeScope = bindDependencyMethod(registration, 'dispose')
    } catch (cause) {
      // 已登记却没有可用的撤销句柄，保留原移交结果供 owner 核对。
      entry.unconfirmedScopeReturns.push(registration)
      try {
        Promise.prototype.then.call(registration, undefined, () => {})
      } catch {
        // 非 Promise 的坏句柄同样由本轮保留。
      }
      throw cause
    }
    if (!withinDispatchWindow(entry)) {
      revokeScope(entry)
      return
    }
    try {
      const run = execute(entry)
      entry.supervision = superviseDriverRun(run, (event) =>
        progress(entry, event),
      )
    } catch (cause) {
      revokeScope(entry)
      throw cause
    }
    void entry.supervision.fault.then((fault) => {
      if (fault) halt(entry, false)
    })
    // 退出与 EOF 分别监督。Driver 已退出时立即收回其作用域。
    void entry.supervision.exit.then(() => revokeScope(entry))
    entry.report = await entry.supervision.finished
  }

  /** 始终留下本轮工作句柄；launch 失败也必须走独立的收尾核对。 */
  async function launch(entry: OwnedTurn) {
    try {
      await dispatch(entry)
    } catch {
      entry.executeFailed = entry.dispatched && entry.supervision === null
      halt(entry, false)
    } finally {
      entry.launchEnded = true
      try {
        await settle(entry)
      } catch {
        entry.blocked = true
      }
    }
  }

  /** 构造有界观察副本；清理拒绝与业务未知调用分别保留。 */
  function inspect() {
    return copy(
      [...owned.values()].map((entry) => ({
        target: entry.target,
        dispatched: entry.dispatched,
        commitPending: entry.pending !== null,
        exitPending:
          entry.dispatched && entry.report?.exit.status !== 'fulfilled',
        controlPending: entry.interruptPending,
        settlementBlocked: entry.blocked,
        indeterminateInvocationIds:
          entry.report?.stream.result?.indeterminateInvocationIds ?? [],
      })),
    )
  }

  /** 绑定可信解析结果；不能让委托悄悄更换 Caller、请求或目标 Profile。 */
  async function access(
    caller: Parameters<RuntimeFacade['readTurn']>[0],
    request: Parameters<CoreDependencies['callerAccess']['resolve']>[1],
    options?: RuntimeReadOptions,
  ) {
    const captured = copy(caller)
    const stable = copy(request)
    const result = await callerAccess.resolve(captured, stable, options)
    const principal =
      captured.type === 'connection' ? captured.session : captured.principal
    if (
      result.ok &&
      (!same(result.value.caller, captured) ||
        !same(result.value.request, stable) ||
        result.value.scope.hostEpoch !== hostEpoch ||
        result.value.scope.principal.profileId !== principal.profileId ||
        result.value.scope.principal.subjectId !== principal.subjectId ||
        (stable.method === 'turn/interrupt' &&
          result.value.scope.access !== 'write'))
    )
      throw new Error('Controller 访问解析改变了可信绑定')
    return result
  }

  /** 精确读取同一边界上的 Thread/Turn；查询取消不控制任何已接纳执行。 */
  async function read(
    scope: PersistenceScope,
    params: { readonly threadId: string; readonly turnId: string },
    options?: PersistenceOperationOptions,
  ) {
    options?.signal?.throwIfAborted()
    const result = await persistence.read(
      scope,
      (view) => readBoundTurn(view, scope, params),
      options,
    )
    options?.signal?.throwIfAborted()
    return result
  }

  /** 取得 owner 后初始化本轮资源；任何准备失败仍由原 launch/settlement 收尾。 */
  function launchAccepted(
    entry: OwnedTurn,
    hooks: ReturnType<HookRegistry['captureTurn']> | undefined,
  ) {
    try {
      // 步骤与 Turn 通知共用原接纳配置中的 Agent 范围。
      hooks?.bind(
        entry.context,
        entry.admission.configuration.agent.agentDefinitionId,
      )
    } catch {
      halt(entry, false)
    }
    if (!accepting || entry.abort.signal.aborted) halt(entry, true)
    if (entry.context.deadlineAt !== null) {
      try {
        armDeadline(entry)
      } catch {
        halt(entry, false)
      }
    }
    entry.work = Promise.resolve().then(() => launch(entry))
  }

  /** 根和子接纳共用 owner；核对后接管的未派发记录只取得结算资格。 */
  function transfer(
    input: PersistedTurnAdmission,
    context: TurnExecutionContext,
    abort: AbortController,
    hooks: ReturnType<HookRegistry['captureTurn']> | undefined,
    source: {
      parent?: OwnedTurn
      toolSignal?: AbortSignal
      job?: JobClaim | undefined
      task?: ReturnType<typeof captureToolTask> | undefined
      workflow?: WorkflowRunTarget | undefined
      settlementOnly?: boolean
    } = {},
  ) {
    const { parent, toolSignal, job, task, workflow, settlementOnly } = source
    const accepted = copy(input)
    const target = copy({
      hostEpoch: context.hostEpoch,
      principal: context.principal,
      execution: context.execution,
    })
    assertAdmissionTransfer(accepted, context, target, hostEpoch, abort.signal)
    if (!settlementOnly && accepted.toolTaskFingerprint !== task?.fingerprint)
      throw new Error('Controller 工具任务接纳摘要不一致')
    if (owned.has(key(target))) throw new Error('Controller 接纳移交身份不一致')
    const entry: OwnedTurn = {
      job,
      toolTask: task?.input,
      workflow,
      target,
      admission: accepted,
      context,
      abort,
      driver: null,
      supervision: null,
      report: null,
      mailbox: createControlMailbox(limits.maxControlTasks),
      work: Promise.resolve(),
      settlement: null,
      unconfirmedTimerReturns: [],
      unconfirmedScopeReturns: [],
      disposeScope: null,
      releaseHooks: hooks?.dispose,
      parent,
      releaseParent: undefined,
      interrupt: null,
      interruptPending: false,
      cancellation: null,
      cancelTimer: null,
      cancelRequested: false,
      faulted: false,
      dispatched: false,
      executeFailed: false,
      launchEnded: false,
      blocked: false,
      pending: null,
    }
    owned.set(key(target), entry)
    if (settlementOnly) {
      entry.faulted = true
      entry.launchEnded = true
      abort.abort()
      return entry
    }
    if (parent && toolSignal) {
      const stop = () => halt(entry, true)
      parent.abort.signal.addEventListener('abort', stop, { once: true })
      toolSignal.addEventListener('abort', stop, { once: true })
      entry.releaseParent = () => {
        parent.abort.signal.removeEventListener('abort', stop)
        toolSignal.removeEventListener('abort', stop)
      }
      if (!currentParent(parent) || toolSignal.aborted) stop()
    }
    launchAccepted(entry, hooks)
    return entry
  }

  /** 核对原提交后只结算原 Turn。仍未观察到的接纳和结算均保留原定位。 */
  async function settleUndispatched(
    id: string,
    recovery: UndispatchedAdmission,
  ) {
    if (!recovery.entry) {
      const { pending, candidate, abort } = recovery
      const observed = await owner.reconcileAdmission(pending)
      if (
        observed.status !== 'confirmed' ||
        observed.attempt !== 'matched' ||
        !same(observed.evidence.receipt, candidate.admission.receipt)
      )
        return
      const { status } = observed.evidence.turn.turn
      if (isTerminalTurnStatus(status)) {
        admissions.delete(id)
        undispatched.delete(id)
        return
      }
      if (status !== 'created') return
      recovery.entry = transfer(
        candidate.admission,
        candidate.context,
        abort,
        undefined,
        { settlementOnly: true },
      )
      admissions.delete(id)
      observeTurnFact(
        dependencies.observability,
        candidate.context,
        candidate.createdFact,
      )
    }
    const { entry } = recovery
    const targetKey = key(entry.target)
    if (owned.get(targetKey) === entry) {
      if (entry.pending) await owner.reconcileCommit(entry.target)
      else await settle(entry)
    }
    if (owned.get(targetKey) !== entry) undispatched.delete(id)
  }

  function reconcileUndispatched(id: string, recovery: UndispatchedAdmission) {
    recovery.work ??= Promise.resolve()
      .then(() => settleUndispatched(id, recovery))
      .catch(() => {
        // 端口异常时保留原 owner，后续继续核对原尝试。
      })
      .finally(() => {
        recovery.work = undefined
      })
    return recovery.work
  }

  function reconcileOrchestration() {
    for (const [id, recovery] of undispatched)
      void reconcileUndispatched(id, recovery)
  }

  function startTurn(
    caller: Parameters<RuntimeFacade['startTurn']>[0],
    params: Parameters<RuntimeFacade['startTurn']>[1],
    job?: JobClaim,
    toolTask?: ReturnType<typeof captureToolTask>,
    workflow?: WorkflowRunTarget,
    selection?: BrowserTurnSelection | ExpertTurnCommand | ChatTurnCommand,
  ): ReturnType<RuntimeFacade['startTurn']> {
    if (!accepting)
      return Promise.resolve(
        unavailable('HOST_UNAVAILABLE', 'Controller 已停止接纳或达到容量'),
      )
    const replayOnly =
      owned.size + preparing.size + admissions.size >= limits.maxOwnedTurns
    if (replayOnly && replaying.size >= limits.maxOwnedTurns)
      return Promise.resolve(
        unavailable('HOST_UNAVAILABLE', '原接纳查询容量已满'),
      )
    const abort = new AbortController()
    const pool = replayOnly ? replaying : preparing
    pool.add(abort)
    let hooks: ReturnType<HookRegistry['captureTurn']> | undefined
    let transferred = false
    const task = (async () => {
      try {
        hooks = hookRegistry?.captureTurn(abort.signal)
      } catch {
        return unavailable(
          'HOST_UNAVAILABLE',
          'Hook 注册正在释放或无法固定接纳集合',
        )
      }
      let outcome: TurnAdmissionOutcome
      try {
        outcome = await admission.admit(
          copy(caller),
          copy(TurnStartParamsSchema.parse(params)),
          abort.signal,
          replayOnly ? 'replay-only' : undefined,
          job,
          toolTask?.fingerprint,
          workflow,
          toolTask?.workspace,
          selection,
        )
      } catch (cause) {
        if (!job && !toolTask) throw cause
        // 接纳端口用独立的 unconfirmed 结果保留可能提交的尝试。
        return unavailable('HOST_UNAVAILABLE', '编排 Turn 接纳未提交')
      }
      if (outcome.status === 'rejected' || outcome.status === 'unconfirmed') {
        if (outcome.status === 'unconfirmed') {
          const pending = copy(outcome.pending)
          const id = admissionKey(pending)
          admissions.set(id, pending)
          if (outcome.settlement) {
            const recovery = { pending, candidate: outcome.settlement, abort }
            undispatched.set(id, recovery)
            void reconcileUndispatched(id, recovery)
          }
        }
        return freeze({ ok: false as const, error: outcome.error })
      }
      if (outcome.status === 'replayed')
        return freeze({ ok: true as const, value: outcome.receipt })
      const accepted = transfer(
        outcome.admission,
        outcome.context,
        abort,
        hooks,
        { job, task: toolTask, workflow },
      )
      transferred = true
      return freeze({ ok: true as const, value: accepted.admission.receipt })
    })().finally(() => {
      if (!transferred) hooks?.dispose()
    })
    preparations.add(task)
    void task.then(
      () => {
        pool.delete(abort)
        preparations.delete(task)
      },
      () => {
        pool.delete(abort)
        preparations.delete(task)
      },
    )
    return task
  }

  const facade: TurnController['facade'] = Object.freeze({
    startTurn: (caller, params) => startTurn(caller, params),
    readTurn: async (caller, params, inputOptions) => {
      const options = readOptions(inputOptions)
      options?.signal?.throwIfAborted()
      const resolved = await access(
        caller,
        { method: 'turn/read', params },
        options,
      )
      if (!resolved.ok) return resolved
      if (resolved.value.request.method !== 'turn/read')
        throw new Error('Turn 查询方法不匹配')
      return read(resolved.value.scope, resolved.value.request.params, options)
    },
    interruptTurn: async (caller, params) => {
      const resolved = await access(caller, {
        method: 'turn/interrupt',
        params,
      })
      if (!resolved.ok) return resolved
      if (resolved.value.request.method !== 'turn/interrupt')
        throw new Error('Turn 取消方法不匹配')
      const current = await read(
        resolved.value.scope,
        resolved.value.request.params,
        { priority: 'control' },
      )
      if (!current.ok) return current
      const target = [...owned.values()].find(
        (entry) =>
          entry.target.principal.profileId ===
            resolved.value.scope.principal.profileId &&
          entry.target.execution.threadId === current.value.turn.threadId &&
          entry.target.execution.turnId === current.value.turn.turnId,
      )
      let snapshot = current.value
      if (!isTerminalTurnStatus(snapshot.turn.status)) {
        if (!target)
          return unavailable(
            'HOST_UNAVAILABLE',
            '目标执行不归当前 Controller；须由恢复流程核对',
          )
        halt(target, true)
        try {
          snapshot = await cancelFact(target)
        } catch {
          target.blocked = true
          return unavailable(
            target.pending ? 'RESULT_INDETERMINATE' : 'HOST_UNAVAILABLE',
            target.pending
              ? '取消事实尚未确认，请查询并核对目标执行'
              : '取消事实未能保存，须继续监督目标执行',
          )
        }
      }
      return freeze({
        ok: true,
        value: TurnInterruptResultSchema.parse({
          threadId: snapshot.turn.threadId,
          turnId: snapshot.turn.turnId,
          status: snapshot.turn.status,
          throughSeq: snapshot.throughSeq,
        }),
      })
    },
  })

  const collectLocalDelegation: TurnControllerOwner['collectLocalDelegation'] =
    async (intent, receipt) => {
      const proof = activeToolDispatch(intent)
      const origin = proof?.snapshot.origin
      const delegation = dependencies.localDelegation
      if (
        !delegation ||
        !proof ||
        origin?.source !== 'model' ||
        origin.lineage.type !== 'root' ||
        proof.snapshot.tool.toolName !== DELEGATE_AGENT
      )
        return null
      const { principal } = intent.context
      const parent = owned.get(
        key({ hostEpoch, principal, execution: origin.turn }),
      )
      if (!parent) return null
      const child = owned.get(
        key({ hostEpoch, principal, execution: receipt.execution }),
      )
      const lineage = child?.context.lineage
      if (
        child &&
        (child.parent !== parent ||
          lineage?.type !== 'delegation' ||
          lineage.parentInvocationId !== proof.snapshot.invocationId ||
          lineage.delegationId !== receipt.delegation.delegationId)
      )
        return null
      // 原父和工具信号由 transfer 绑定子取消，等待时不占用父邮箱或 SQLite 事务。
      await child?.work
      const lookup = {
        threadId: origin.turn.threadId,
        turnId: origin.turn.turnId,
        invocationId: proof.snapshot.invocationId,
      }
      let readable = false
      if (!proof.signal.aborted) {
        const current = await delegation
          .reconcile({ type: 'internal', hostEpoch, principal }, lookup, {
            signal: proof.signal,
          })
          .catch(() => null)
        readable =
          current?.status === 'confirmed' &&
          same(current.execution, receipt.execution) &&
          same(current.delegation, receipt.delegation)
      }
      // 已取消的执行仍用原 owner 完成必要记账，不能用失效的操作信号停止收尾。
      const result = await serial(parent, async () =>
        recordLocalDelegationResult(
          persistence,
          await ownerScope(parent.target),
          lookup,
          receipt,
          readable,
        ),
      )
      return readable || proof.signal.aborted ? result : null
    }

  const owner = Object.freeze<TurnControllerOwner>({
    hostEpoch,
    startChatTurn: (principal, input, isCurrent) => {
      const params = ChatTurnStartParamsSchema.parse(input)
      return startTurn(
        { type: 'internal', hostEpoch, principal },
        chatTurnRequest(params),
        undefined,
        undefined,
        undefined,
        Object.freeze({
          expectedThroughSeq: params.expectedThroughSeq,
          ...(params.selection && { selection: params.selection }),
          isCurrent,
        }),
      )
    },
    startExpertTurn: (principal, input, isCurrent) => {
      const { params, command } = captureExpertTurn(input, isCurrent)
      return startTurn(
        { type: 'internal', hostEpoch, principal },
        params,
        undefined,
        undefined,
        undefined,
        command,
      )
    },
    startBrowserTurn: (principal, params, { grantId, readTab, extraction }) =>
      startTurn(
        { type: 'internal', hostEpoch, principal },
        params,
        undefined,
        undefined,
        undefined,
        Object.freeze({
          grantId,
          readTab,
          ...(extraction && { extraction: Object.freeze({ ...extraction }) }),
        }),
      ),
    toolTasks: Object.freeze<ToolTaskExecution>({
      start: async (request, source) => {
        const task = captureToolTask(request)
        const workflow = source && copy(WorkflowRunTargetSchema.parse(source))
        if (
          task.params.clientRequestId.startsWith(
            WORKFLOW_TOOL_REQUEST_PREFIX,
          ) !== Boolean(workflow)
        )
          return unavailable(
            'CAPABILITY_UNSUPPORTED',
            '工具任务请求键与 Workflow 来源不一致',
          )
        return startTurn(
          { type: 'internal', hostEpoch, principal: request.principal },
          task.params,
          undefined,
          task,
          workflow,
        )
      },
      interruptWorkflow: ({ principal, workflow, turnId }) => {
        const entry = [...owned.values()].find(
          (turn) =>
            turn.workflow?.workflowRunId === workflow.workflowRunId &&
            turn.workflow.threadId === workflow.threadId &&
            turn.target.execution.turnId === turnId &&
            same(turn.target.principal, principal),
        )
        if (entry) halt(entry, true)
      },
    }),
    agentJobs: {
      reconcileAdmissions: reconcileOrchestration,
      start: ({ principal, params, claim }) =>
        startTurn(
          { type: 'internal', hostEpoch, principal },
          params,
          copy(claim),
        ),
      interrupt({ principal, threadId, jobId }) {
        const entry = [...owned.values()].find(
          (turn) =>
            turn.job?.jobId === jobId &&
            turn.job.threadId === threadId &&
            same(turn.target.principal, principal),
        )
        if (entry) halt(entry, true)
      },
    } satisfies AgentJobExecution,
    collectLocalDelegation,
    admitLocalDelegation: async (
      intent: ToolInvocationIntent,
      request: LocalDelegationTask,
    ) => {
      const delegation = dependencies.localDelegation
      const proof = activeToolDispatch(intent)
      const origin = proof?.snapshot.origin
      if (!delegation || !proof || origin?.source !== 'model')
        return rejectLocalDelegation(
          'PERMISSION_DENIED',
          '委派须从已取得排他占用的工具进入',
        )
      const taskInput = captureLocalDelegationTask(request)
      const { principal } = intent.context
      const target = { hostEpoch, principal, execution: origin.turn }
      const parent = owned.get(key(target))
      if (parent) delegationParents.add(parent)
      const invocationKey = JSON.stringify([
        principal.profileId,
        proof.snapshot.invocationId,
      ])
      if (
        (delegationTasks.size >= limits.maxControlTasks &&
          !delegationTasks.has(invocationKey)) ||
        preparations.size >= limits.maxOwnedTurns + limits.maxControlTasks
      )
        return rejectLocalDelegation('HOST_UNAVAILABLE', '委派接纳容量已满')
      const previous = delegationTasks.get(invocationKey)
      const abort = new AbortController()
      let hooks: ReturnType<HookRegistry['captureTurn']> | undefined
      let transferred = false
      const task = (async () => {
        if (previous) await previous.task.catch(() => {})
        const replayOnly =
          unknownDelegations.get(invocationKey) ??
          (!accepting ||
            owned.size + preparing.size + admissions.size >=
              limits.maxOwnedTurns)
        if (!replayOnly && parent) {
          preparing.add(abort)
          try {
            hooks = hookRegistry?.captureTurn(abort.signal)
          } catch {
            return rejectLocalDelegation(
              'HOST_UNAVAILABLE',
              '无法固定子执行 Hook 集合',
            )
          }
        }
        const outcome = await delegation.admit(
          proof,
          taskInput,
          parent && {
            context: parent.context,
            configuration: parent.admission.configuration,
          },
          abort.signal,
          replayOnly,
          () => parent !== undefined && currentParent(parent),
        )
        if (outcome.status === 'unconfirmed') {
          unknownDelegations.set(invocationKey, copy(outcome.pending))
          admissions.set(
            admissionKey(outcome.pending.child),
            copy(outcome.pending.child),
          )
        }
        if (outcome.status !== 'accepted') return outcome
        if (!parent) throw new Error('新委派缺少父 owner')
        transfer(outcome.admission, outcome.context, abort, hooks, {
          parent,
          toolSignal: proof.signal,
        })
        transferred = true
        return freeze({
          status: outcome.status,
          delegation: outcome.delegation,
          execution: outcome.execution,
          receipt: outcome.receipt,
        })
      })().finally(() => {
        preparing.delete(abort)
        if (!transferred) hooks?.dispose()
      })
      delegationTasks.set(invocationKey, { parent, task })
      preparations.add(task)
      const finished = () => {
        if (delegationTasks.get(invocationKey)?.task === task)
          delegationTasks.delete(invocationKey)
        preparations.delete(task)
      }
      void task.then(finished, finished)
      return task
    },
    stop: () => {
      if (!accepting) return
      accepting = false
      for (const abort of preparing) abort.abort()
      for (const abort of replaying) abort.abort()
      for (const entry of owned.values()) {
        halt(entry, true)
      }
    },
    inspect,
    pendingAdmissions: () => copy([...admissions.values()]),
    wait: async (inputOptions?: RuntimeReadOptions) => {
      const options = readOptions(inputOptions)
      options?.signal?.throwIfAborted()
      const work = (async () => {
        await Promise.allSettled([...preparations])
        reconcileOrchestration()
        await Promise.allSettled(
          [...undispatched.values()].map((recovery) => recovery.work),
        )
        await Promise.allSettled(
          [...owned.values()].map(async (entry) => {
            await entry.work
            await entry.settlement
            await entry.mailbox.idle()
            await entry.interrupt
          }),
        )
      })()
      // 观察超时只移除本监听；原任务和 owner 记录继续存在。
      const signal = options?.signal
      if (signal)
        await new Promise<void>((resolve, reject) => {
          const cancel = () => {
            signal.removeEventListener('abort', cancel)
            reject(signal.reason)
          }
          signal.addEventListener('abort', cancel, { once: true })
          if (signal.aborted) cancel()
          void work.then(() => {
            signal.removeEventListener('abort', cancel)
            resolve()
          })
        })
      else await work
      return copy({
        accepting,
        preparing: preparing.size + replaying.size,
        executions: inspect(),
        admissions: [...admissions.values()],
      })
    },
    reconcileCommit: async (target: DriverExecutionTarget) => {
      const entry = owned.get(key(copy(target)))
      if (!entry || !same(entry.target, target))
        throw new Error('只能核对当前 owner 的精确执行')
      const confirmed = await serial(entry, async () => {
        const pending = entry.pending
        if (!pending?.complete || pending.events.length === 0) return false
        const scope = await ownerScope(entry.target)
        const first = pending.events[0]
        const last = pending.events.at(-1)
        if (!first || !last) return false
        const matched = await persistence.read(scope, async (view) => {
          if (view.projectorVersion !== CORE_PROJECTOR_VERSION)
            throw new Error('不支持提交核对投影版本')
          const thread = ThreadSnapshotSchema.parse(
            await view.threads.read(entry.target.execution.threadId),
          )
          if (
            thread.thread.profileId !== entry.target.principal.profileId ||
            thread.thread.threadId !== entry.target.execution.threadId
          )
            throw new Error('提交核对 Thread 范围不一致')
          if (thread.throughSeq < last.seq) return false
          const events = await readLifecycleBatch(
            view,
            {
              profileId: entry.target.principal.profileId,
              threadId: entry.target.execution.threadId,
            },
            first.seq - 1,
            last.seq,
            () => {},
          )
          return same(events, pending.events)
        })
        if (matched) {
          entry.pending = null
          for (const event of pending.events) notifyTurnHook(entry, event)
        }
        return matched
      })
      if (confirmed) {
        if (!entry.abort.signal.aborted && !entry.launchEnded)
          halt(entry, false)
        try {
          await settle(entry)
        } catch {
          entry.blocked = true
        }
      }
      return confirmed
    },
    reconcileAdmission: async (
      pending: TurnAdmissionPending,
      options?: RuntimeReadOptions,
    ) => {
      const query = readOptions(options)
      query?.signal?.throwIfAborted()
      const captured = copy(pending)
      if (!same(admissions.get(admissionKey(captured)), captured))
        throw new Error('只能核对本 Controller 持有的接纳定位')
      const target = copy({
        hostEpoch: captured.hostEpoch,
        principal: captured.principal,
        execution: captured.proposedExecution,
      })
      const scope = await ownerScope(target)
      query?.signal?.throwIfAborted()
      return reconciliation.reconcileTurnAdmission(scope, captured, query)
    },
    retrySettlement: async (target: DriverExecutionTarget) => {
      const captured = copy(target)
      const entry = owned.get(key(captured))
      if (!entry || !same(entry.target, captured))
        throw new Error('只能结算当前 owner 的精确执行')
      await settle(entry)
    },
  })
  return Object.freeze({ facade, owner })
}

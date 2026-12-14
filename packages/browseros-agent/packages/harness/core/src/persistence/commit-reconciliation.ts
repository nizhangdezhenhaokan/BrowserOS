/** 一次只读核对公共 Turn 接纳；缺失不是回滚证明，确认也不是执行许可。 */
import type { TurnExecutionIdentity } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistedLocalDelegation,
  PersistedTurnAdmission,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeFailure } from '@browseros/harness-core-api/runtime-facade'
import { EventsReadResultSchema } from '@browseros/harness-protocol/app/event-stream'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  TurnSchema,
  type TurnSnapshot,
  TurnSnapshotSchema,
  TurnStartParamsSchema,
  type TurnStartResult,
  TurnStartResultSchema,
} from '@browseros/harness-protocol/app/turn'
import { TurnCreatedEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { CoreDependencies } from '../core-dependencies'
import { CORE_PROJECTOR_VERSION } from '../events/project-event'
import { projectTurnEvent } from '../events/projectors/turn-projector'
import type { TurnAdmissionPending } from '../runtime/turn-admission'
import { occupiesActiveTurnSlot } from '../state/turn-state'
import { readLifecycleBatch } from './projection-transaction'

/** 仅转换有限持久 DTO，不转换函数、signal 或仓储。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 同一快照内核对过的历史凭据和当前投影；不含配置、授权、signal 或资源。 */
export interface TurnAdmissionCommitEvidence {
  readonly receipt: Readonly<TurnStartResult>
  readonly thread: ReadonlyData<ThreadSnapshot>
  readonly turn: ReadonlyData<TurnSnapshot>
  readonly execution: TurnExecutionIdentity
}

/** 未提供“已回滚”分支：当前 read 契约没有原事务最终退出/未提交的负面证明。 */
export type TurnAdmissionReconciliation =
  | {
      readonly status: 'confirmed'
      readonly pending: TurnAdmissionPending
      readonly evidence: TurnAdmissionCommitEvidence
      /** 比较原 Host、主体与三项执行身份；matched 仍不能复活执行 owner。 */
      readonly attempt: 'matched' | 'other'
    }
  | {
      readonly status: 'conflict'
      readonly pending: TurnAdmissionPending
      readonly evidence: TurnAdmissionCommitEvidence
      readonly error: RuntimeFailure
    }
  | {
      readonly status: 'pending'
      readonly pending: TurnAdmissionPending
      /** 仅说明本次快照未观察到记录，不能推断旧写入以后不会提交。 */
      readonly reason: 'not-observed'
    }

/** 可信 owner 的内部核对面；scope 必须新解析，不能从历史 pending/context 推导授权。 */
export interface CommitReconciliation {
  readonly reconcileTurnAdmission: (
    scope: PersistenceScope,
    pending: TurnAdmissionPending,
    options?: PersistenceOperationOptions,
  ) => Promise<TurnAdmissionReconciliation>
}

/** 只借用一致读取面，不索取写库、Driver、Clock、IDs 或服务生命周期权。 */
export type CommitReconciliationDependencies = Pick<
  CoreDependencies,
  'hostEpoch'
> & {
  readonly persistence: Pick<HarnessPersistence, 'read'>
}

/** 有限 JSON 先完整校验，再复制；隐藏字段、getter 和非法原型不能被复制清洗。 */
function copy<T>(input: T): T {
  JsonValueSchema.parse(input)
  return freeze(structuredClone(input))
}

/** 只冻结自有有限副本，不触碰上游对象或原生句柄。 */
function freeze<T>(input: T): T {
  if (input !== null && typeof input === 'object') {
    for (const child of Object.values(input)) freeze(child)
    Object.freeze(input)
  }
  return input
}

/** 调用前已经过 JSON 校验；内部边界也禁止第二套身份和原生权限字段。 */
function keys(input: object, expected: readonly string[]): void {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(input, key))
  )
    throw new Error('提交核对字段不匹配')
}

/** 身份不 trim，不将数值或空值转成新的标识。 */
function identity(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0)
    throw new Error('提交核对身份必须为非空字符串')
  return input
}

/** 请求 Schema 固定字段顺序；比较原始输入与预算省略语义，不重解析默认配置。 */
function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** pending 只作定位，允许跨 Host 核对历史尝试，不恢复其权限或 Agent 实例。 */
function capturePending(input: TurnAdmissionPending): TurnAdmissionPending {
  const value = copy(input)
  keys(value, [
    'hostEpoch',
    'principal',
    'request',
    'proposedExecution',
    ...(value.toolTaskFingerprint === undefined ? [] : ['toolTaskFingerprint']),
    ...(value.browserGrantFingerprint === undefined
      ? []
      : ['browserGrantFingerprint']),
  ])
  if (
    value.toolTaskFingerprint !== undefined &&
    !/^[a-f0-9]{64}$/.test(value.toolTaskFingerprint)
  )
    throw new Error('工具任务核对摘要无效')
  if (
    value.browserGrantFingerprint !== undefined &&
    (value.toolTaskFingerprint !== undefined ||
      !/^[a-f0-9]{64}$/.test(value.browserGrantFingerprint))
  )
    throw new Error('Browser Tab 核对摘要无效')
  keys(value.principal, ['profileId', 'subjectId'])
  keys(value.proposedExecution, ['threadId', 'turnId', 'agentInstanceId'])
  identity(value.hostEpoch)
  identity(value.principal.profileId)
  identity(value.principal.subjectId)
  identity(value.proposedExecution.turnId)
  identity(value.proposedExecution.agentInstanceId)
  const request = TurnStartParamsSchema.parse(value.request)
  if (value.proposedExecution.threadId !== request.threadId)
    throw new Error('待核对执行与原请求 Thread 不一致')
  return freeze({ ...value, request })
}

/** 当前 owner 可代表另一获准主体收尾；Profile 不能变，当前范围也不能借用旧 Host。 */
function captureScope(
  input: PersistenceScope,
  pending: TurnAdmissionPending,
  hostEpoch: string,
): PersistenceScope {
  const scope = copy(input)
  keys(scope, ['hostEpoch', 'principal', 'authorization', 'access'])
  keys(scope.principal, ['profileId', 'subjectId'])
  keys(scope.authorization, ['scopeId', 'policyRevision'])
  identity(scope.principal.subjectId)
  identity(scope.authorization.scopeId)
  identity(scope.authorization.policyRevision)
  if (
    scope.hostEpoch !== hostEpoch ||
    scope.principal.profileId !== pending.principal.profileId ||
    (scope.access !== 'read' && scope.access !== 'write')
  )
    throw new Error('提交核对须使用当前 Host 与同 Profile 的已授权范围')
  return scope
}

/** 查询取消独立于旧 Turn 的执行 signal；只按数据描述符捕获原生句柄。 */
function captureOptions(
  input?: PersistenceOperationOptions,
): PersistenceOperationOptions | undefined {
  if (input === undefined) return undefined
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('提交核对选项必须为普通对象')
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
    throw new Error('提交核对只接受独立的原生查询 signal')
  return Object.freeze({ signal: signal.value as AbortSignal })
}

/** 只复核会被消费的历史关联，不将配置/预算重新求值，也不返回历史授权数据。 */
function captureAdmission(
  input: PersistedTurnAdmission,
  pending: TurnAdmissionPending,
) {
  const value = copy(input)
  keys(value, [
    'request',
    'receipt',
    'configuration',
    'context',
    ...(value.toolTaskFingerprint === undefined ? [] : ['toolTaskFingerprint']),
    ...(value.browserGrantFingerprint === undefined
      ? []
      : ['browserGrantFingerprint']),
  ])
  if (
    (value.configuration.driver.kind === 'tool-task') !==
    (value.toolTaskFingerprint !== undefined)
  )
    throw new Error('工具任务接纳记录的来源无效')
  if (
    value.browserGrantFingerprint !== undefined &&
    (value.configuration.driver.kind !== 'native-loop' ||
      value.configuration.agent.agentDefinitionId !== 'orchestrator' ||
      value.context.lineage.type !== 'root' ||
      !/^[a-f0-9]{64}$/.test(value.browserGrantFingerprint))
  )
    throw new Error('Browser Tab 接纳记录的来源无效')
  keys(value.context, [
    'hostEpoch',
    'principal',
    'execution',
    'lineage',
    'authorization',
    'budget',
    'deadlineAt',
  ])
  keys(value.context.principal, ['profileId', 'subjectId'])
  keys(value.context.execution, ['threadId', 'turnId', 'agentInstanceId'])
  const { lineage } = value.context
  keys(
    lineage,
    lineage.type === 'root'
      ? ['type']
      : [
          'type',
          'parentThreadId',
          'parentTurnId',
          'parentItemId',
          'parentInvocationId',
          'delegationId',
        ],
  )
  identity(value.context.hostEpoch)
  identity(value.context.principal.subjectId)
  identity(value.context.execution.agentInstanceId)
  const request = TurnStartParamsSchema.parse(value.request)
  const receipt = TurnStartResultSchema.parse(value.receipt)
  if (
    request.threadId !== pending.request.threadId ||
    request.clientRequestId !== pending.request.clientRequestId ||
    receipt.threadId !== request.threadId ||
    receipt.acceptedSeq < 2 ||
    value.context.principal.profileId !== pending.principal.profileId ||
    value.configuration.profileId !== pending.principal.profileId ||
    value.context.execution.threadId !== request.threadId ||
    value.context.execution.turnId !== receipt.turnId
  )
    throw new Error('已观察接纳记录的键、凭据或历史执行关联损坏')
  return freeze({ ...value, request, receipt })
}

/** 所有事实/投影从一个 read 回调读取；不能混合查询前后不同水位或 live 状态。 */
async function evidence(
  view: PersistenceReadView,
  admission: PersistedTurnAdmission,
  checkQuery: () => void,
): Promise<TurnAdmissionCommitEvidence> {
  const { receipt, configuration, context } = admission
  const foundThread = await view.threads.read(receipt.threadId)
  checkQuery()
  const thread = ThreadSnapshotSchema.parse(foundThread)
  if (
    thread.thread.profileId !== context.principal.profileId ||
    thread.thread.threadId !== receipt.threadId ||
    thread.thread.agentDefinitionId !== configuration.agent.agentDefinitionId ||
    thread.thread.driver !== configuration.driver.kind ||
    thread.thread.origin.type !== context.lineage.type ||
    (thread.thread.origin.type === 'delegation' &&
      (context.lineage.type !== 'delegation' ||
        thread.thread.origin.delegationId !== context.lineage.delegationId ||
        thread.thread.origin.parentThreadId !==
          context.lineage.parentThreadId)) ||
    thread.throughSeq < receipt.acceptedSeq
  )
    throw new Error('接纳记录与当前 Thread 归属、配置或水位不一致')
  const foundTurn = await view.turns.read(receipt.threadId, receipt.turnId)
  checkQuery()
  const turn = TurnSnapshotSchema.parse(foundTurn)
  if (
    turn.turn.threadId !== receipt.threadId ||
    turn.turn.turnId !== receipt.turnId ||
    turn.turn.clientRequestId !== admission.request.clientRequestId ||
    turn.turn.acceptedSeq !== receipt.acceptedSeq ||
    turn.turn.driver !== thread.thread.driver ||
    turn.throughSeq !== thread.throughSeq ||
    (occupiesActiveTurnSlot(turn.turn.status)
      ? thread.activeTurnId !== turn.turn.turnId
      : thread.activeTurnId === turn.turn.turnId)
  )
    throw new Error('接纳凭据、当前 Turn 与活跃槽位不一致')
  // 只取接纳位置的一条事实，不依赖检查点是否恰在当前头，也不假设输入 Item 紧邻接纳。
  const afterSeq = receipt.acceptedSeq - 1
  const page = EventsReadResultSchema.parse(
    await view.events.read({
      threadId: receipt.threadId,
      afterSeq,
      throughSeq: receipt.acceptedSeq,
    }),
  )
  checkQuery()
  if (
    page.profileId !== context.principal.profileId ||
    page.threadId !== receipt.threadId ||
    page.afterSeq !== afterSeq ||
    page.throughSeq !== receipt.acceptedSeq ||
    page.events.length !== 1 ||
    page.nextAfterSeq !== null
  )
    throw new Error('接纳事实缺失或固定读取窗口不一致')
  const created = TurnCreatedEventSchema.parse(page.events[0])
  projectTurnEvent(
    { profileId: context.principal.profileId, threadId: receipt.threadId },
    null,
    created,
  )
  // 仅比较不可变字段，动态状态取当前投影；不是回退状态或补写历史。
  const expected = TurnSchema.parse({
    ...created.payload.turn,
    status: turn.turn.status,
    startedAt: turn.turn.startedAt,
    completedAt: turn.turn.completedAt,
    error: turn.turn.error,
  })
  if (created.seq !== receipt.acceptedSeq || !same(expected, turn.turn))
    throw new Error('当前 Turn 的固定字段与原接纳事实不一致')
  return copy({ receipt, thread, turn, execution: context.execution })
}

/** 在同一只读快照核对双流、工具卡、私有边与原子接纳。返回证据不移交 owner。 */
export async function readLocalDelegationCommit(
  view: PersistenceReadView,
  edge: PersistedLocalDelegation,
  profileId: string,
  checkQuery: () => void,
) {
  const { parent, child, reference, parentSeq } = edge
  const parentTurn = await view.turns.read(parent.threadId, parent.turnId)
  const parentAdmission =
    parentTurn &&
    (await view.admissions.find(
      parent.threadId,
      parentTurn.turn.clientRequestId,
    ))
  const original = await view.admissions.find(
    child.threadId,
    edge.childRequestId,
  )
  const lineage = original?.context.lineage
  if (
    parentAdmission?.context.lineage.type !== 'root' ||
    !same(parentAdmission.context.execution, parent) ||
    !original ||
    lineage?.type !== 'delegation' ||
    original.context.budget.accountId !==
      parentAdmission.context.budget.accountId ||
    !same(original.context.execution, child) ||
    lineage.parentThreadId !== parent.threadId ||
    lineage.parentTurnId !== parent.turnId ||
    lineage.parentItemId !== edge.parentItemId ||
    lineage.parentInvocationId !== edge.parentInvocationId ||
    lineage.delegationId !== reference.delegationId ||
    original.configuration.agent.agentDefinitionId !==
      reference.targetAgentId ||
    original.context.principal.profileId !== profileId
  )
    throw new Error('委派关联缺少对应的子接纳')
  const observed = await evidence(view, original, checkQuery)
  const parentEvents = await readLifecycleBatch(
    view,
    { profileId, threadId: parent.threadId },
    parentSeq - 1,
    parentSeq + 1,
    checkQuery,
  )
  const [created, updated] = parentEvents
  const card = await view.items.read(parent.threadId, edge.parentItemId)
  const childEvents = await readLifecycleBatch(
    view,
    { profileId, threadId: child.threadId },
    0,
    observed.receipt.acceptedSeq + 1,
    checkQuery,
  )
  const [threadCreated, turnCreated, input] = childEvents
  if (
    created?.type !== 'delegation/created' ||
    created.turnId !== parent.turnId ||
    created.itemId !== edge.parentItemId ||
    created.payload.invocationId !== edge.parentInvocationId ||
    !same(created.payload.delegation, reference) ||
    updated?.type !== 'item/updated' ||
    updated.itemId !== edge.parentItemId ||
    updated.payload.item.payload.type !== 'tool_call' ||
    !same(updated.payload.item.payload.delegation, reference) ||
    card?.turnId !== parent.turnId ||
    card.payload.type !== 'tool_call' ||
    card.payload.invocationId !== edge.parentInvocationId ||
    !same(card.payload.delegation, reference) ||
    threadCreated?.type !== 'thread/created' ||
    !same(threadCreated.payload.thread.origin, observed.thread.thread.origin) ||
    turnCreated?.type !== 'turn/created' ||
    turnCreated.seq !== observed.receipt.acceptedSeq ||
    input?.type !== 'item/created' ||
    input.turnId !== child.turnId ||
    input.payload.item.payload.type !== 'user_message' ||
    !same(input.payload.item.payload.content, original.request.input)
  )
    throw new Error('原委派的父流、子流或工具卡证据不完整')
  checkQuery()
  return { edge, admission: original, child: observed }
}

/** 恢复任一端前都核对该 Turn 实际关联的父子事实。 */
async function verifyAdmissionDelegations(
  view: PersistenceReadView,
  admission: PersistedTurnAdmission,
  checkQuery: () => void,
) {
  const { lineage, execution } = admission.context
  if (lineage.type === 'delegation') {
    const edge = await view.delegations?.parentOf(
      execution.threadId,
      execution.turnId,
    )
    if (!edge || !same(edge.child, execution))
      throw new Error('子 Turn 缺少原委派关联')
    await readLocalDelegationCommit(
      view,
      edge,
      admission.context.principal.profileId,
      checkQuery,
    )
  } else {
    const children = await view.delegations?.children(
      execution.threadId,
      execution.turnId,
    )
    for (const edge of children ?? []) {
      if (!same(edge.parent, execution)) throw new Error('委派父 owner 不一致')
      await readLocalDelegationCommit(
        view,
        edge,
        admission.context.principal.profileId,
        checkQuery,
      )
    }
  }
}

/**
 * 按原接纳定位核对，子执行还须证明本地委派边。
 * 当前 scope 由可信 owner 在调用前解析，Storage 仍须执行真实授权/范围过滤。
 */
export function createCommitReconciliation(
  dependencies: CommitReconciliationDependencies,
): CommitReconciliation {
  const hostEpoch = identity(dependencies.hostEpoch)
  const read = dependencies.persistence.read.bind(dependencies.persistence)
  return Object.freeze<CommitReconciliation>({
    reconcileTurnAdmission: async (inputScope, inputPending, inputOptions) => {
      const pending = capturePending(inputPending)
      const scope = captureScope(inputScope, pending, hostEpoch)
      const options = captureOptions(inputOptions)
      const checkQuery = () => options?.signal?.throwIfAborted()
      checkQuery()
      let callbacks = 0
      let result: TurnAdmissionReconciliation | undefined
      /** 只返回回调内形成的稳定证据，不接受端口在结束时替换结果。 */
      function complete(value: TurnAdmissionReconciliation) {
        result = freeze(value)
        return result
      }
      await read(
        scope,
        async (view): Promise<TurnAdmissionReconciliation> => {
          if (++callbacks !== 1) throw new Error('提交核对不能隐式重跑读取回调')
          checkQuery()
          if (view.projectorVersion !== CORE_PROJECTOR_VERSION)
            throw new Error('提交核对不支持当前持久投影版本')
          const found = await view.admissions.find(
            pending.request.threadId,
            pending.request.clientRequestId,
          )
          checkQuery()
          if (found === null)
            return complete({
              status: 'pending',
              pending,
              reason: 'not-observed',
            })
          const admission = captureAdmission(found, pending)
          const observed = await evidence(view, admission, checkQuery)
          await verifyAdmissionDelegations(view, admission, checkQuery)
          if (
            !same(admission.request, pending.request) ||
            admission.toolTaskFingerprint !== pending.toolTaskFingerprint ||
            admission.browserGrantFingerprint !==
              pending.browserGrantFingerprint ||
            (pending.browserGrantFingerprint !== undefined &&
              admission.context.principal.subjectId !==
                pending.principal.subjectId)
          )
            return complete({
              status: 'conflict',
              pending,
              evidence: observed,
              error: {
                message: '原幂等键已有不同的完整输入',
                data: {
                  code: HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT,
                  retryable: false,
                  threadId: pending.request.threadId,
                  turnId: observed.receipt.turnId,
                },
              },
            })
          const { context } = admission
          const proposed = pending.proposedExecution
          const matched =
            context.hostEpoch === pending.hostEpoch &&
            context.principal.subjectId === pending.principal.subjectId &&
            context.execution.threadId === proposed.threadId &&
            context.execution.turnId === proposed.turnId &&
            context.execution.agentInstanceId === proposed.agentInstanceId
          return complete({
            status: 'confirmed',
            pending,
            evidence: observed,
            attempt: matched ? 'matched' : 'other',
          })
        },
        options,
      )
      checkQuery()
      if (callbacks !== 1 || result === undefined)
        throw new Error('提交核对须在一致读取回调内取得证据')
      return result
    },
  })
}

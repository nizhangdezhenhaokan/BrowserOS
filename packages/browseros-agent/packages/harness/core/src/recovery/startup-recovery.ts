/** 给定可信 root 接纳目标的启动恢复；只核对和中断，不取得旧执行或重做副作用。 */
import type {
  PersistenceScope,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeFailure,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { ThreadSnapshotSchema } from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  type TurnSnapshot,
  TurnSnapshotSchema,
  TurnStartParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import type { HarnessLifecycleEvent } from '@browseros/harness-protocol/events/lifecycle'
import {
  HarnessErrorDataSchema,
  JsonValueSchema,
} from '@browseros/harness-protocol/rpc/schema'
import type { CoreDependencies } from '../core-dependencies'
import { readDependencyMember } from '../dependency-member'
import { CORE_PROJECTOR_VERSION, projectEvent } from '../events/project-event'
import {
  createCommitReconciliation,
  type TurnAdmissionCommitEvidence,
} from '../persistence/commit-reconciliation'
import {
  appendLifecycleFact,
  captureWriteConfirmation,
  loadProjection,
  loadTurnProjection,
  readLifecycleBatch,
  saveTurnProjection,
} from '../persistence/projection-transaction'
import {
  DELEGATE_AGENT,
  missingDelegationResults,
} from '../runtime/local-delegation-result'
import type { TurnAdmissionPending } from '../runtime/turn-admission'
import { planTurnSettlement } from '../runtime/turn-settlement'

/** 只对持久 DTO 提供嵌套只读面，不映射服务、signal 或 cause。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 此 signal 属于启动 owner；取消后仍等待已开始的端口返回，不使用 Promise.race 抛弃收尾。 */
export interface StartupRecoveryOptions {
  readonly signal: AbortSignal
}

/** 可信检查必须确认旧 Host 已隔离、相关活动资源已退出、领域未知事实已有同库权威记录。 */
export interface StartupRecoveryCheck {
  readonly hostEpoch: CoreDependencies['hostEpoch']
  readonly scope: Extract<PersistenceScope, { access: 'write' }>
  readonly admission: TurnAdmissionPending
  readonly evidence: TurnAdmissionCommitEvidence
}

/** 在事务外核对；成功不授予写权限，也不代表未知工具操作已成功/失败或可重做。 */
export type StartupRecoveryVerifier = (
  check: StartupRecoveryCheck,
  signal: AbortSignal,
) => Promise<RuntimeResult<null>>

/** 只消费已存在的窄端口；没有全局扫描、默认放行、Driver、模型或实例 disposer。 */
export type StartupRecoveryDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'persistence' | 'clock'
> & {
  readonly verifyRecovery: StartupRecoveryVerifier
  /** 正在恢复或提交未决的目标共用有界名额。 */
  readonly maxOwnedRecoveries: number
  /** 单个原子恢复批次的最大事实数，超限不追加事实，主动回滚。 */
  readonly maxRecoveryFacts: number
}

/** 原恢复尝试的监督资料；只提供定位与原批次，不能用作执行、写库或资源授权。 */
export interface StartupRecoveryPending {
  readonly admission: TurnAdmissionPending
  readonly afterSeq: number
  readonly events: readonly ReadonlyData<HarnessLifecycleEvent>[]
  readonly complete: boolean
  readonly snapshot: ReadonlyData<TurnSnapshot> | null
}

/** 阻塞不暗示旧事务回滚；busy/capacity 也不进入后端。 */
export type StartupRecoveryBlockedReason =
  | 'not-observed'
  | 'input-conflict'
  | 'attempt-mismatch'
  | 'verification-refused'
  | 'stale-snapshot'
  | 'capacity'
  | 'busy'
  | 'fact-limit'

/** recovered 只确认公共中断提交；不把公共摘要或空未知列表当作完整领域结算。 */
export type StartupRecoveryResult =
  | {
      [S in 'recovered' | 'unchanged']: {
        readonly status: S
        readonly admission: TurnAdmissionPending
        readonly snapshot: Readonly<TurnSnapshot>
      }
    }['recovered' | 'unchanged']
  | {
      readonly status: 'blocked'
      readonly admission: TurnAdmissionPending
      readonly reason: StartupRecoveryBlockedReason
      readonly error: RuntimeFailure | null
    }
  | { readonly status: 'unconfirmed'; readonly pending: StartupRecoveryPending }

/** 只有原完整批次及当前投影正面匹配才确认；缺失、不同和原批次不完整均继续保留。 */
export type StartupRecoveryReconciliation =
  | {
      readonly status: 'confirmed'
      readonly pending: StartupRecoveryPending
      readonly snapshot: Readonly<TurnSnapshot>
    }
  | { readonly status: 'pending'; readonly pending: StartupRecoveryPending }

/** boot/可信 owner 的局部恢复面；调用方须保存未决并负责提供完整、获准的启动工作集。 */
export interface StartupRecovery {
  readonly recoverTurn: (
    scope: Extract<PersistenceScope, { access: 'write' }>,
    admission: TurnAdmissionPending,
    options: StartupRecoveryOptions,
  ) => Promise<StartupRecoveryResult>
  readonly pending: () => readonly StartupRecoveryPending[]
  /** 共享实际排空屏障；未知批次保留时保持 pending，不接受取消冒充提交确认。 */
  readonly wait: () => Promise<void>
  /** 显式只读核对，不再次调用 verifier、重写恢复批次或清理领域账本。 */
  readonly reconcile: (
    scope: PersistenceScope,
    admission: TurnAdmissionPending,
    options: StartupRecoveryOptions,
  ) => Promise<StartupRecoveryReconciliation>
}

/** 原生句柄剥离前只读自有数据属性；有限 DTO 另走既有严格 JSON 校验。 */
function fields(input: unknown, expected: readonly string[]) {
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('恢复要求普通数据对象')
  const names = Reflect.ownKeys(input),
    result: Record<string, unknown> = Object.create(null)
  if (
    names.length !== expected.length ||
    !expected.every((name) => names.includes(name))
  )
    throw new Error('恢复字段不匹配')
  for (const name of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(input, name)
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
      throw new Error('恢复不能使用访问器或隐藏字段')
    result[name] = descriptor.value
  }
  return result
}
/** 只复制/冻结自有有限数据，不冻结 signal、后端或不透明 cause。 */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
function copy<T>(value: T): T {
  JsonValueSchema.parse(value)
  return freeze(structuredClone(value))
}
function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b)
}
function identity(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('恢复身份不能为空')
  return value
}
function integer(value: unknown, minimum = 1): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum
  )
    throw new Error('恢复时间/容量必须为安全整数')
  return value
}

/** 直接复用接纳定位结构；首期仅处理另一 Host 的 root 尝试，不处理当前实例的活动执行。 */
function captureAdmission(
  input: TurnAdmissionPending,
  hostEpoch: string,
): TurnAdmissionPending {
  const value = copy(input)
  fields(value, [
    'hostEpoch',
    'principal',
    'request',
    'proposedExecution',
    ...(value.toolTaskFingerprint === undefined ? [] : ['toolTaskFingerprint']),
    ...(value.browserGrantFingerprint === undefined
      ? []
      : ['browserGrantFingerprint']),
  ])
  fields(value.principal, ['profileId', 'subjectId'])
  fields(value.proposedExecution, ['threadId', 'turnId', 'agentInstanceId'])
  identity(value.hostEpoch)
  identity(value.principal.profileId)
  identity(value.principal.subjectId)
  identity(value.proposedExecution.turnId)
  identity(value.proposedExecution.agentInstanceId)
  const request = TurnStartParamsSchema.parse(value.request)
  if (
    value.hostEpoch === hostEpoch ||
    value.proposedExecution.threadId !== request.threadId
  )
    throw new Error('恢复必须定位另一 Host 的原执行')
  return freeze({
    hostEpoch: value.hostEpoch,
    principal: {
      profileId: value.principal.profileId,
      subjectId: value.principal.subjectId,
    },
    request,
    ...(value.toolTaskFingerprint === undefined
      ? {}
      : { toolTaskFingerprint: value.toolTaskFingerprint }),
    ...(value.browserGrantFingerprint === undefined
      ? {}
      : { browserGrantFingerprint: value.browserGrantFingerprint }),
    proposedExecution: {
      threadId: value.proposedExecution.threadId,
      turnId: value.proposedExecution.turnId,
      agentInstanceId: value.proposedExecution.agentInstanceId,
    },
  })
}
function key(admission: TurnAdmissionPending) {
  return JSON.stringify([
    admission.hostEpoch,
    admission.principal.profileId,
    admission.principal.subjectId,
    admission.proposedExecution.threadId,
    admission.proposedExecution.turnId,
    admission.proposedExecution.agentInstanceId,
  ])
}

/** 可信 owner 可用另一收尾主体，但当前 Host、Profile 与实际读写种类必须匹配。 */
function captureScope(
  input: PersistenceScope,
  admission: TurnAdmissionPending,
  hostEpoch: string,
  write: boolean,
) {
  const scope = copy(input)
  fields(scope, ['hostEpoch', 'principal', 'authorization', 'access'])
  fields(scope.principal, ['profileId', 'subjectId'])
  fields(scope.authorization, ['scopeId', 'policyRevision'])
  identity(scope.principal.subjectId)
  identity(scope.authorization.scopeId)
  identity(scope.authorization.policyRevision)
  if (
    scope.hostEpoch !== hostEpoch ||
    scope.principal.profileId !== admission.principal.profileId ||
    (write
      ? scope.access !== 'write'
      : !['read', 'write'].includes(scope.access))
  )
    throw new Error('恢复范围或访问种类不一致')
  return scope
}
/** 不读取 signal.reason；取消只是停止继续准备，不能证明写入回滚或资源退出。 */
function captureSignal(input: StartupRecoveryOptions) {
  const value = fields(input, ['signal']),
    signal = value.signal as AbortSignal
  Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get?.call(
    signal,
  )
  if (!(signal instanceof AbortSignal)) throw new Error('恢复需要原生启动信号')
  return signal
}

/** 强制检查显式返回 null 或严格业务拒绝，不接受默认 truthy 或未验证错误载荷。 */
function verifyResult(input: RuntimeResult<null>): RuntimeResult<null> {
  const value = copy(input)
  if (value.ok === true) {
    fields(value, ['ok', 'value'])
    if (value.value !== null) throw new Error('恢复核对成功值必须为 null')
    return value
  }
  fields(value, ['ok', 'error'])
  fields(value.error, ['message', 'data'])
  if (value.ok !== false || typeof value.error.message !== 'string')
    throw new Error('恢复核对结果无效')
  HarnessErrorDataSchema.parse(value.error.data)
  return value
}
function blocked(
  admission: TurnAdmissionPending,
  reason: StartupRecoveryBlockedReason,
  error: RuntimeFailure | null = null,
): StartupRecoveryResult {
  return freeze({ status: 'blocked', admission, reason, error })
}

/** 构造不扫描或恢复；端口方法固定到原实例，不索取输入服务的生命周期权限。 */
export function createStartupRecovery(
  input: StartupRecoveryDependencies,
): StartupRecovery {
  const data = fields(input, [
    'hostEpoch',
    'persistence',
    'clock',
    'verifyRecovery',
    'maxOwnedRecoveries',
    'maxRecoveryFacts',
  ])
  const hostEpoch = identity(data.hostEpoch),
    maxOwned = integer(data.maxOwnedRecoveries),
    maxFacts = integer(data.maxRecoveryFacts)
  const persistence = data.persistence as CoreDependencies['persistence'],
    clock = data.clock as CoreDependencies['clock']
  const read = readDependencyMember(persistence, 'read'),
    write = readDependencyMember(persistence, 'write'),
    now = readDependencyMember(clock, 'now')
  if (
    typeof read !== 'function' ||
    typeof write !== 'function' ||
    typeof now !== 'function' ||
    typeof data.verifyRecovery !== 'function'
  )
    throw new Error('恢复必须显式提供可信可调用接线')
  const port: CoreDependencies['persistence'] = Object.freeze({
    read: Function.prototype.bind.call(read, persistence),
    write: Function.prototype.bind.call(write, persistence),
  })
  const verify: StartupRecoveryVerifier = Function.prototype.bind.call(
    data.verifyRecovery,
    input,
  )
  const readTime = (now as CoreDependencies['clock']['now']).bind(clock)
  const reconciliation = createCommitReconciliation({
    hostEpoch,
    persistence: port,
  })
  const owned = new Map<
    string,
    {
      admission: TurnAdmissionPending
      active: boolean
      pending: StartupRecoveryPending | null
    }
  >()
  let drain: { promise: Promise<void>; resolve: () => void } | null = null
  /** 已开始调用与未决均离开后才释放共享屏障，不轮询、重写或重跑检查。 */
  function drained() {
    if (owned.size === 0 && drain) {
      const ready = drain
      drain = null
      ready.resolve()
    }
  }

  /** 写回只接受核对时同一快照；任何推进都主动回滚，由可信 owner 重新选择目标。 */
  async function recover(
    scope: Extract<PersistenceScope, { access: 'write' }>,
    admission: TurnAdmissionPending,
    evidence: TurnAdmissionCommitEvidence,
    signal: AbortSignal,
    entry: { pending: StartupRecoveryPending | null },
  ): Promise<StartupRecoveryResult> {
    const batch: {
      admission: TurnAdmissionPending
      afterSeq: number
      events: HarnessLifecycleEvent[]
      complete: boolean
      snapshot: TurnSnapshot | null
    } = {
      admission,
      afterSeq: evidence.turn.throughSeq,
      events: [],
      complete: false,
      snapshot: null,
    }
    let callbacks = 0,
      action: 'commit' | 'rollback' | null = null
    let captured: StartupRecoveryResult | null = null
    /** 保留原批次，后续只核对这个尝试；不把 unexpected reject 解释为未提交。 */
    const unconfirmed = (): StartupRecoveryResult => {
      entry.pending = copy(batch)
      return freeze({ status: 'unconfirmed', pending: entry.pending })
    }
    let outcome: PersistenceWriteResult<StartupRecoveryResult>
    try {
      outcome = await port.write(
        scope,
        async (tx) => {
          if (++callbacks !== 1) throw new Error('恢复事务回调不能重跑')
          signal.throwIfAborted()
          if (tx.projectorVersion !== CORE_PROJECTOR_VERSION)
            throw new Error('恢复不支持当前投影版本')
          const thread = ThreadSnapshotSchema.parse(
            await tx.threads.read(admission.request.threadId),
          )
          signal.throwIfAborted()
          if (!same(thread, evidence.thread)) {
            action = 'rollback'
            captured = blocked(admission, 'stale-snapshot')
            return { action, value: captured }
          }
          const current = TurnSnapshotSchema.parse(
            await tx.turns.read(
              admission.request.threadId,
              admission.proposedExecution.turnId,
            ),
          )
          signal.throwIfAborted()
          if (!same(current, evidence.turn))
            throw new Error('恢复原 Turn 仓储行与核对快照不一致')
          const before = await loadTurnProjection(
            tx,
            thread,
            admission.proposedExecution.turnId,
            () => signal.throwIfAborted(),
          )
          const original = before.turns.find(
            (turn) => turn.turnId === admission.proposedExecution.turnId,
          )
          if (
            !same(original, evidence.turn.turn) ||
            thread.activeTurnId !== original?.turnId
          )
            throw new Error('恢复原 Turn 与事务投影不一致')
          const delegated = before.items.some(
            ({ payload }) =>
              payload.type === 'tool_call' &&
              payload.toolName === DELEGATE_AGENT &&
              payload.delegation,
          )
            ? await missingDelegationResults(
                tx,
                admission.proposedExecution,
                () => signal.throwIfAborted(),
              )
            : []
          // 先补原子结果，原中断计划随后使用同批新的父流水位。
          const plan = planTurnSettlement({
            scope: {
              profileId: thread.thread.profileId,
              threadId: thread.thread.threadId,
            },
            snapshot: {
              ...evidence.turn,
              throughSeq: evidence.turn.throughSeq + delegated.length,
            },
            items: before.items,
            report: null,
            cancelRequested: false,
            faulted: true,
          })
          if (plan.facts.length + delegated.length > maxFacts) {
            action = 'rollback'
            captured = blocked(admission, 'fact-limit')
            return { action, value: captured }
          }
          let state = before
          for (const fact of [...delegated, ...plan.facts]) {
            signal.throwIfAborted()
            const event = await appendLifecycleFact(
              tx,
              thread,
              state.snapshot.throughSeq,
              (position) => fact(position, integer(readTime(), 0)),
            )
            batch.events.push(event)
            state = projectEvent(state, event)
          }
          signal.throwIfAborted()
          const updated = state.turns.find(
            (turn) => turn.turnId === original?.turnId,
          )
          batch.snapshot = TurnSnapshotSchema.parse({
            turn: updated,
            throughSeq: state.snapshot.throughSeq,
          })
          if (!original || !updated || updated.status !== 'interrupted')
            throw new Error('恢复只能保存中断事实')
          await saveTurnProjection(
            tx,
            before,
            state,
            original,
            updated,
            batch.events,
          )
          signal.throwIfAborted()
          action = 'commit'
          captured = freeze({
            status: 'recovered',
            admission,
            snapshot: batch.snapshot,
          })
          batch.complete = true
          return { action, value: captured }
        },
        { signal },
      )
    } catch {
      return unconfirmed()
    }
    // 确认对象同样不能通过 getter 或畸形返回丢失原批次；cause 保持不透明。
    const confirmation = captureWriteConfirmation(outcome)
    if (confirmation === null) return unconfirmed()
    // 只有写端口明确的 failed 分支证明未提交，不从任意抛出的 cause 猜测回滚。
    if (confirmation.status === 'failed') throw confirmation.cause
    if (confirmation.status === 'indeterminate') return unconfirmed()
    if (
      callbacks !== 1 ||
      captured === null ||
      (confirmation.status === 'committed') !== (action === 'commit') ||
      (action === 'commit' && !batch.complete)
    )
      return unconfirmed()
    // 提交确认后取消也不能改写已确认恢复事实；外层 start 仍须复核自己的 signal。
    return captured
  }

  return Object.freeze<StartupRecovery>({
    recoverTurn: async (inputScope, inputAdmission, options) => {
      const admission = captureAdmission(inputAdmission, hostEpoch),
        signal = captureSignal(options)
      const scope = captureScope(
        inputScope,
        admission,
        hostEpoch,
        true,
      ) as Extract<PersistenceScope, { access: 'write' }>
      signal.throwIfAborted()
      const id = key(admission),
        existing = owned.get(id)
      if (existing) {
        if (!same(existing.admission, admission))
          throw new Error('恢复不能替换原尝试输入')
        if (existing.active) return blocked(admission, 'busy')
        if (existing.pending)
          return freeze({ status: 'unconfirmed', pending: existing.pending })
      }
      if (owned.size >= maxOwned) return blocked(admission, 'capacity')
      const entry = {
        admission,
        active: true,
        pending: null as StartupRecoveryPending | null,
      }
      owned.set(id, entry)
      try {
        const observed = await reconciliation.reconcileTurnAdmission(
          scope,
          admission,
          { signal },
        )
        if (observed.status === 'pending')
          return blocked(admission, 'not-observed')
        if (observed.status === 'conflict')
          return blocked(admission, 'input-conflict', observed.error)
        if (observed.attempt !== 'matched')
          return blocked(admission, 'attempt-mismatch')
        signal.throwIfAborted()
        const checked = verifyResult(
          await verify(
            freeze({
              hostEpoch,
              scope,
              admission,
              evidence: observed.evidence,
            }),
            signal,
          ),
        )
        signal.throwIfAborted()
        if (!checked.ok)
          return blocked(admission, 'verification-refused', checked.error)
        if (isTerminalTurnStatus(observed.evidence.turn.turn.status))
          return freeze({
            status: 'unchanged',
            admission,
            snapshot: observed.evidence.turn,
          })
        return await recover(scope, admission, observed.evidence, signal, entry)
      } finally {
        entry.active = false
        if (!entry.pending) owned.delete(id)
        drained()
      }
    },
    pending: () =>
      Object.freeze(
        [...owned.values()].flatMap((entry) =>
          entry.pending ? [entry.pending] : [],
        ),
      ),
    wait: () => {
      if (owned.size === 0) return Promise.resolve()
      if (!drain) {
        let resolve!: () => void
        const promise = new Promise<void>((done) => {
          resolve = done
        })
        drain = { promise, resolve }
      }
      return drain.promise
    },
    reconcile: async (inputScope, inputAdmission, options) => {
      const admission = captureAdmission(inputAdmission, hostEpoch),
        scope = captureScope(inputScope, admission, hostEpoch, false),
        signal = captureSignal(options)
      signal.throwIfAborted()
      const id = key(admission),
        entry = owned.get(id)
      if (!entry?.pending || entry.active || !same(entry.admission, admission))
        throw new Error('只能核对本恢复实例持有且已退出的原尝试')
      const pending = entry.pending,
        unresolved: StartupRecoveryReconciliation = freeze({
          status: 'pending',
          pending,
        })
      const first = pending.events[0],
        last = pending.events.at(-1)
      if (!pending.complete || !pending.snapshot || !first || !last)
        return unresolved
      entry.active = true
      try {
        let callbacks = 0,
          snapshot: TurnSnapshot | null = null
        await port.read(
          scope,
          async (view) => {
            if (
              ++callbacks !== 1 ||
              view.projectorVersion !== CORE_PROJECTOR_VERSION
            )
              throw new Error('恢复核对不能重跑或更换投影版本')
            signal.throwIfAborted()
            const thread = ThreadSnapshotSchema.parse(
              await view.threads.read(admission.request.threadId),
            )
            signal.throwIfAborted()
            if (
              thread.thread.profileId !== admission.principal.profileId ||
              thread.thread.threadId !== admission.request.threadId
            )
              throw new Error('恢复核对范围不一致')
            if (thread.throughSeq < last.seq) return
            const current = TurnSnapshotSchema.parse(
              await view.turns.read(
                admission.request.threadId,
                admission.proposedExecution.turnId,
              ),
            )
            signal.throwIfAborted()
            if (
              current.throughSeq !== thread.throughSeq ||
              thread.activeTurnId === admission.proposedExecution.turnId
            )
              throw new Error('恢复核对 Turn 水位/活跃槽位不一致')
            if (!same(current.turn, pending.snapshot?.turn)) return
            const events = await readLifecycleBatch(
              view,
              {
                profileId: admission.principal.profileId,
                threadId: admission.request.threadId,
              },
              first.seq - 1,
              last.seq,
              () => signal.throwIfAborted(),
            )
            if (!same(events, pending.events)) return
            const state = await loadProjection(view, thread, () =>
              signal.throwIfAborted(),
            )
            const turn = state.turns.find(
              (value) => value.turnId === admission.proposedExecution.turnId,
            )
            if (!same(turn, pending.snapshot?.turn)) return
            snapshot = TurnSnapshotSchema.parse({
              turn,
              throughSeq: thread.throughSeq,
            })
          },
          { signal },
        )
        signal.throwIfAborted()
        if (callbacks !== 1) throw new Error('恢复核对必须取得一致读取证据')
        if (!snapshot) return unresolved
        owned.delete(id)
        return freeze({ status: 'confirmed', pending, snapshot })
      } finally {
        entry.active = false
        drained()
      }
    },
  })
}

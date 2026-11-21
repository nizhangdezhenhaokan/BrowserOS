/** Turn 的纯结算规划；生成候选结果与事实工厂，不取得执行权、提交事务或释放槽位。 */
import type { DriverResult } from '@browseros/harness-core-api/execution-driver'
import type { PersistenceEventPosition } from '@browseros/harness-core-api/ports/persistence'
import {
  type ThreadItem,
  ThreadItemSchema,
} from '@browseros/harness-protocol/app/item'
import {
  isTerminalTurnStatus,
  type Turn,
  type TurnSnapshot,
  TurnSnapshotSchema,
} from '@browseros/harness-protocol/app/turn'
import { HarnessEventEnvelopeSchema } from '@browseros/harness-protocol/events/envelope'
import {
  type ItemCompletedEvent,
  ItemCompletedEventSchema,
  type TurnSettledEvent,
  TurnSettledEventSchema,
  type TurnStatusChangedEvent,
  TurnStatusChangedEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { TurnProjectionScope } from '../events/projectors/turn-projector'
import { canTransitionTurnStatus } from '../state/turn-state'
import { captureDriverResult } from './driver-event'
import type { DriverRunReport } from './driver-run-supervisor'

/** 仅转换公共数据，不将报告中的不透明 cause 或原生句柄当作 JSON。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 来自本次事务前态，报告存在时必须来自原单轮监督；本身不授予写入或退出许可。 */
export interface TurnSettlementInput {
  readonly scope: TurnProjectionScope
  readonly snapshot: Readonly<TurnSnapshot>
  readonly items: readonly ReadonlyData<ThreadItem>[]
  /** 恢复没有本轮报告时可为 null；真实退出/旧 owner 隔离仍须在规划外证明。 */
  readonly report: DriverRunReport | null
  readonly cancelRequested: boolean
  readonly faulted: boolean
}

/** 只使用 Storage 实际分配的位置和显式 Clock 读数；同步工厂不进行 I/O。 */
export type TurnSettlementFactFactory = (
  position: PersistenceEventPosition,
  now: number,
) => TurnStatusChangedEvent | ItemCompletedEvent | TurnSettledEvent

/** 固定前态上的有序计划；result 不是持久终态，facts 不能脱离原事务前态执行。 */
export interface TurnSettlementPlan {
  readonly result: DriverResult
  /** 必要的 cancelling → 开放助手收敛 → 唯一 turn/settled。 */
  readonly facts: readonly TurnSettlementFactFactory[]
}

/** 只捕获对象自己的可枚举数据属性，不执行访问器或遍历 cause 内部。 */
function data(input: unknown): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('结算输入要求普通数据对象')
  const result: Record<string, unknown> = Object.create(null)
  for (const name of Reflect.ownKeys(input)) {
    const field = Object.getOwnPropertyDescriptor(input, name)
    if (
      typeof name !== 'string' ||
      !field?.enumerable ||
      !Object.hasOwn(field, 'value')
    )
      throw new Error('结算输入不能包含隐藏属性或访问器')
    result[name] = field.value
  }
  return result
}

/** 进程内对象也保持闭合；报告的 cause 只作为不透明字段存在。 */
function keys(value: Record<string, unknown>, expected: readonly string[]) {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((name) => Object.hasOwn(value, name))
  )
    throw new Error('结算输入字段不匹配')
}

/** 只冻结自有 DTO/工厂，不冻结外部报告、异常或调用者对象。 */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** 只提取结果和健康条件；错误 cause 可以含循环或敏感后端数据，绝不复制到计划。 */
function observation(input: DriverRunReport | null) {
  if (input === null) return { result: null, healthy: false }
  const report = data(input)
  keys(report, ['stream', 'exit'])
  const exit = data(report.exit)
  if (exit.status !== 'fulfilled')
    throw new Error('退出未确认，不能规划 Turn 结算')
  keys(exit, ['status'])
  const stream = data(report.stream)
  if (stream.status !== 'eof' && stream.status !== 'failed')
    throw new Error('结算流报告状态无效')
  keys(
    stream,
    stream.status === 'eof'
      ? ['status', 'result', 'violation', 'progress']
      : ['status', 'cause', 'result', 'violation', 'progress'],
  )
  const progress = data(stream.progress)
  if (progress.status !== 'accepted' && progress.status !== 'failed')
    throw new Error('结算进展报告状态无效')
  keys(
    progress,
    progress.status === 'accepted' ? ['status'] : ['status', 'cause'],
  )
  return {
    result: stream.result === null ? null : captureDriverResult(stream.result),
    healthy:
      stream.status === 'eof' &&
      stream.violation === null &&
      progress.status === 'accepted',
  }
}

/** 从 Controller 原逻辑提取：取消、故障和开放助手只能收紧结果，不改写操作未知事实。 */
function selectResult(
  observed: ReturnType<typeof observation>,
  turn: Turn,
  cancelRequested: boolean,
  faulted: boolean,
  hasOpenItems: boolean,
): DriverResult {
  let final: DriverResult =
    observed.healthy && observed.result && !faulted
      ? observed.result
      : {
          status: 'interrupted',
          error: null,
          indeterminateInvocationIds:
            observed.result?.indeterminateInvocationIds ?? [],
        }
  const unknown = final.indeterminateInvocationIds
  if (cancelRequested && !faulted)
    final = {
      status: 'cancelled',
      error: null,
      indeterminateInvocationIds: unknown,
    }
  if (hasOpenItems && final.status === 'completed')
    final = {
      status: 'interrupted',
      error: null,
      indeterminateInvocationIds: unknown,
    }
  if (
    turn.status === 'cancelling' &&
    !['cancelled', 'interrupted'].includes(final.status)
  )
    final = {
      status: 'interrupted',
      error: null,
      indeterminateInvocationIds: unknown,
    }
  return freeze(final)
}

/** 时间只用于字段收紧，不代替 Storage 的事件位置或 Thread 顺序。 */
function timestamp(now: number) {
  if (!Number.isSafeInteger(now) || now < 0)
    throw new Error('结算时间必须是非负安全整数')
  return now
}

/** 使用本项目纯迁移规则核对计划出边，不补造 startedAt 或重新打开终态。 */
function transition(turn: Turn, status: Turn['status']) {
  if (!canTransitionTurnStatus(turn.status, status))
    throw new Error('结算状态迁移不合法')
}

/** 每个工厂固定原 Thread 水位与顺序；计算期不分配 seq、事件 ID 或发生时间。 */
function factory(
  scope: TurnProjectionScope,
  seq: number,
  create: TurnSettlementFactFactory,
): TurnSettlementFactFactory {
  return Object.freeze((input: PersistenceEventPosition, now: number) => {
    const value = data(input)
    keys(value, [
      'schemaVersion',
      'eventId',
      'profileId',
      'threadId',
      'seq',
      'occurredAt',
    ])
    const position = HarnessEventEnvelopeSchema.parse(value)
    if (
      position.profileId !== scope.profileId ||
      position.threadId !== scope.threadId ||
      position.seq !== seq
    )
      throw new Error('结算位置与原范围或计划顺序不一致')
    return freeze(create(position, timestamp(now)))
  })
}

/** 在 Controller 已核对退出/领域收尾后，从事务读取的公共前态生成稳定候选。 */
export function planTurnSettlement(
  input: TurnSettlementInput,
): TurnSettlementPlan {
  const fields = data(input)
  keys(fields, [
    'scope',
    'snapshot',
    'items',
    'report',
    'cancelRequested',
    'faulted',
  ])
  // 报告不进入 JSON 图校验；公共 DTO、范围和控制标志必须完整可序列化。
  JsonValueSchema.parse({
    scope: fields.scope,
    snapshot: fields.snapshot,
    items: fields.items,
    cancelRequested: fields.cancelRequested,
    faulted: fields.faulted,
  })
  const scopeData = data(fields.scope)
  keys(scopeData, ['profileId', 'threadId'])
  if (
    typeof scopeData.profileId !== 'string' ||
    !scopeData.profileId ||
    typeof scopeData.threadId !== 'string' ||
    !scopeData.threadId
  )
    throw new Error('结算范围必须为非空身份')
  const scope = Object.freeze({
    profileId: scopeData.profileId,
    threadId: scopeData.threadId,
  })
  const snapshot = freeze(TurnSnapshotSchema.parse(fields.snapshot))
  const turn = snapshot.turn
  if (
    turn.threadId !== scope.threadId ||
    turn.acceptedSeq <= 1 ||
    isTerminalTurnStatus(turn.status)
  )
    throw new Error('结算要求范围一致且尚未结束的持久 Turn')
  if (
    typeof fields.cancelRequested !== 'boolean' ||
    typeof fields.faulted !== 'boolean'
  )
    throw new Error('结算控制标志必须为布尔值')
  if (!Array.isArray(fields.items)) throw new Error('结算 Item 必须为数组')
  const items = fields.items.map((item) => freeze(ThreadItemSchema.parse(item)))
  const seen = new Set<string>()
  for (const item of items) {
    if (
      item.profileId !== scope.profileId ||
      item.threadId !== scope.threadId ||
      item.lastSeq > snapshot.throughSeq ||
      seen.has(item.itemId)
    )
      throw new Error('结算 Item 范围、水位或唯一身份不一致')
    if (item.turnId === turn.turnId && item.createdSeq <= turn.acceptedSeq)
      throw new Error('本轮 Item 不能早于接纳事实')
    seen.add(item.itemId)
  }
  const open = items.filter(
    (item) =>
      item.turnId === turn.turnId &&
      item.payload.type === 'assistant_message' &&
      item.payload.status === 'in_progress',
  )
  const observed = observation(fields.report as DriverRunReport | null)
  const result = selectResult(
    observed,
    turn,
    fields.cancelRequested,
    fields.faulted,
    open.length > 0,
  )
  const cancelling =
    result.status === 'cancelled' && turn.status !== 'cancelling'
  const count = 1 + open.length + Number(cancelling)
  if (snapshot.throughSeq > Number.MAX_SAFE_INTEGER - count)
    throw new Error('结算事件序号溢出')
  const facts: TurnSettlementFactFactory[] = []
  const add = (create: TurnSettlementFactFactory) => {
    facts.push(factory(scope, snapshot.throughSeq + facts.length + 1, create))
  }
  let beforeTerminal = turn
  if (cancelling) {
    transition(turn, 'cancelling')
    beforeTerminal = freeze({
      ...turn,
      status: 'cancelling' as const,
      completedAt: null,
      error: null,
    })
    const next = beforeTerminal
    add((position) =>
      TurnStatusChangedEventSchema.parse({
        ...position,
        turnId: turn.turnId,
        type: 'turn/status_changed',
        payload: { turn: next },
      }),
    )
  }
  for (const item of open) {
    if (item.payload.type !== 'assistant_message') continue
    const payload = freeze({ ...item.payload, status: 'interrupted' as const })
    add((position, now) =>
      ItemCompletedEventSchema.parse({
        ...position,
        turnId: turn.turnId,
        itemId: item.itemId,
        type: 'item/completed',
        payload: {
          item: {
            ...item,
            lastSeq: position.seq,
            updatedAt: Math.max(now, item.updatedAt),
            payload,
          },
        },
      }),
    )
  }
  transition(beforeTerminal, result.status)
  add((position, now) =>
    TurnSettledEventSchema.parse({
      ...position,
      turnId: turn.turnId,
      type: 'turn/settled',
      payload: {
        turn: {
          ...turn,
          status: result.status,
          completedAt: Math.max(now, turn.createdAt, turn.startedAt ?? 0),
          error: result.error,
        },
      },
    }),
  )
  return Object.freeze({ result, facts: Object.freeze(facts) })
}

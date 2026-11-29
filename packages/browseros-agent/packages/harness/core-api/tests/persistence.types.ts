/** 仅由 tsc 验证持久化消费者；不执行样例，也不证明数据库事务或约束已经实现。 */

import type {
  HarnessPersistence,
  InitialToolInvocation,
  PersistedTurnAdmission,
  PersistenceDecision,
  PersistenceEventPosition,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { EventsReadResult } from '@browseros/harness-protocol/app/event-stream'
import type { HistoryReadResult } from '@browseros/harness-protocol/app/history'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import type {
  Turn,
  TurnStartParams,
  TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import type { HarnessEventEnvelope } from '@browseros/harness-protocol/events/envelope'
import type {
  HarnessLifecycleEvent,
  ThreadCreatedEvent,
} from '@browseros/harness-protocol/events/lifecycle'

/** 编译期断言不产生运行时校验。 */
type Assert<T extends true> = T

/** 双向可赋值用于核对派生字段与闭合结果状态。 */
type Same<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : false
  : false

/** 四种结果均须能单独提取，提交未知不能与确认未提交折叠成一个成员。 */
type DistinctWriteResults = {
  [TStatus in PersistenceWriteResult<string>['status']]: Same<
    Extract<PersistenceWriteResult<string>, { status: TStatus }>['status'],
    TStatus
  >
}[PersistenceWriteResult<string>['status']]

/** 公共协议记录继续复用；只读数组中的元素也保持只读。 */
export type ProtocolCoverage = [
  Assert<DistinctWriteResults>,
  Assert<
    Same<
      InitialToolInvocation['origin']['source'],
      'model' | 'tool-task' | 'external-mcp'
    >
  >,
  Assert<
    Same<
      Extract<PersistenceWriteResult<string>, { status: 'failed' }>['cause'],
      unknown
    >
  >,
  Assert<
    Same<
      Extract<
        PersistenceWriteResult<string>,
        { status: 'indeterminate' }
      >['cause'],
      unknown
    >
  >,
  Assert<Same<PersistedTurnAdmission['receipt'], Readonly<TurnStartResult>>>,
  Assert<
    Same<
      PersistedTurnAdmission['request']['clientRequestId'],
      TurnStartParams['clientRequestId']
    >
  >,
  Assert<
    Same<
      ThreadProjectionCheckpoint['snapshot']['thread']['driver'],
      Thread['driver']
    >
  >,
  Assert<
    Same<
      PersistenceEventPosition,
      Readonly<
        Pick<
          HarnessEventEnvelope,
          | 'schemaVersion'
          | 'eventId'
          | 'profileId'
          | 'threadId'
          | 'seq'
          | 'occurredAt'
        >
      >
    >
  >,
  Assert<
    Same<
      PersistenceWriteResult<string>['status'],
      'committed' | 'rolled-back' | 'failed' | 'indeterminate'
    >
  >,
  Assert<
    Same<
      Awaited<ReturnType<PersistenceReadView['admissions']['find']>>,
      PersistedTurnAdmission | null
    >
  >,
]

/** 正常只读消费者物化所需数据，不将读事务或仓储句柄返回给其他 owner。 */
export async function consumeRead(
  persistence: HarnessPersistence,
  scope: PersistenceScope,
  options: PersistenceOperationOptions,
): Promise<void> {
  const snapshot = await persistence.read(
    scope,
    async (view) => {
      await view.threads.list({ includeInternal: false })
      await view.turns.read('thread-1', 'turn-1')
      await view.items.read('thread-1', 'item-1')
      await view.admissions.find('thread-1', 'request-1')
      await view.toolInvocations.readAudit?.(
        { auditId: 'audit-1', clientId: 'client-1' },
        'revision-1',
      )
      await view.events.read({
        threadId: 'thread-1',
        afterSeq: 0,
        throughSeq: 10,
      })
      await view.items.history({
        threadId: 'thread-1',
        throughSeq: 10,
        cursor: 'opaque-history',
      })
      await view.checkpoints.latest('thread-1', 10, view.projectorVersion)
      return view.threads.read('thread-1')
    },
    options,
  )
  if (snapshot) {
    const threadId: string = snapshot.thread.threadId
    void threadId
  }
}

/** 线程创建样例仅验证事件工厂与同一事务接线，真实权限、来源和关联仍由 Core 校验。 */
export async function consumeCreation(
  persistence: HarnessPersistence,
  scope: PersistenceScope,
  thread: Thread,
): Promise<void> {
  // 持久化访问类型独立于执行工具的 readOnly，只读持久化范围不能进入写入口。
  if (scope.access !== 'write') return
  const outcome = await persistence.write(scope, async (transaction) => {
    await transaction.threads.insert(thread)
    const created = await transaction.events.append(
      thread.threadId,
      0,
      (position) =>
        ({
          ...position,
          type: 'thread/created',
          payload: { thread },
        }) satisfies ThreadCreatedEvent,
    )
    const exactType: 'thread/created' = created.type
    void exactType
    await transaction.threads.save(
      { thread, activeTurnId: null, throughSeq: created.seq },
      0,
    )
    return { action: 'commit', value: created.eventId }
  })
  if (outcome.status === 'committed') {
    const eventId: string = outcome.value
    const firstType: HarnessLifecycleEvent['type'] | undefined =
      outcome.events[0]?.type
    void [eventId, firstType]
  } else if (outcome.status === 'rolled-back') {
    const noEvents: readonly [] = outcome.events
    void noEvents
  } else {
    // 只检查失败分支类型；结果未知时不能自动重做，cause 不对外序列化。
    const cause: unknown = outcome.cause
    void cause
  }
}

/** 覆盖剩余写入签名，不构造真实命令时序，调用方仍须关联同事务事实和外键。 */
export async function consumeWrites(
  transaction: PersistenceTransaction,
  turn: Turn & { readonly status: 'created' },
  item: ThreadItem,
  admission: PersistedTurnAdmission,
  checkpoint: ThreadProjectionCheckpoint,
): Promise<void> {
  await transaction.turns.insert(turn)
  await transaction.turns.save(turn, 'created')
  await transaction.items.insert(item)
  await transaction.items.save(item, item.lastSeq)
  await transaction.admissions.insert(admission)
  await transaction.checkpoints.insert(checkpoint)
}

/** 四种结果都是显式内部结果；回滚也可以携带原幂等凭据而不声称新提交。 */
export function consumeOutcomes(
  receipt: Readonly<TurnStartResult>,
  events: Extract<
    PersistenceWriteResult<string>,
    { status: 'committed' }
  >['events'],
): void {
  const commit: PersistenceDecision<string> = {
    action: 'commit',
    value: 'done',
  }
  const rollback: PersistenceDecision<Readonly<TurnStartResult>> = {
    action: 'rollback',
    value: receipt,
  }
  const committed: PersistenceWriteResult<string> = {
    status: 'committed',
    value: 'done',
    events,
  }
  const rolledBack: PersistenceWriteResult<Readonly<TurnStartResult>> = {
    status: 'rolled-back',
    value: receipt,
    events: [],
  }
  const failed: PersistenceWriteResult<string> = {
    status: 'failed',
    cause: new Error('已确认回滚'),
  }
  const unknown: PersistenceWriteResult<string> = {
    status: 'indeterminate',
    cause: new Error('提交确认丢失'),
  }
  void [commit, rollback, committed, rolledBack, failed, unknown]
}

/** 读视图只读，不能通过 read 回调取得写能力或手动提交数据库。 */
export function rejectReadWrites(
  view: PersistenceReadView,
  thread: Thread,
): void {
  // @ts-expect-error 读视图没有事件追加入口。
  view.events.append('thread-1', 0, () => undefined)
  // @ts-expect-error 读视图没有 Thread 插入入口。
  view.threads.insert(thread)
  // @ts-expect-error 读视图没有 Turn 更新入口。
  view.turns.save({})
  // @ts-expect-error 读视图没有 Item 写入入口。
  view.items.insert({})
  // @ts-expect-error 接纳查询不能覆盖原记录。
  view.admissions.insert({})
  // @ts-expect-error 私有调用只在写事务中接纳。
  view.toolInvocations.admit({})
  // @ts-expect-error 读视图不持久写入检查点。
  view.checkpoints.insert({})
  // @ts-expect-error 不暴露底层 SQL 连接。
  view.db.exec('BEGIN')
}

/** 已知目标、预期水位和同步工厂不能被省略或替换为任意事件。 */
export function rejectInvalidWrites(
  transaction: PersistenceTransaction,
  event: ThreadCreatedEvent,
  snapshot: ThreadSnapshot,
  turn: Turn,
  item: ThreadItem,
): void {
  // @ts-expect-error append 必须提供日志头比较和工厂。
  transaction.events.append('thread-1', () => event)
  // @ts-expect-error 不允许异步事件工厂挂起或混入外部操作。
  transaction.events.append('thread-1', 0, async () => event)
  const unknownEvent = { ...event, type: 'unknown/fact' as const }
  // @ts-expect-error 未知事件名称不能进入持久事实入口。
  transaction.events.append('thread-1', 0, () => unknownEvent)
  // @ts-expect-error Thread 投影更新需要旧水位。
  transaction.threads.save(snapshot)
  // @ts-expect-error 首次插入只接纳 created，不能将运行中的快照当作新 Turn。
  transaction.turns.insert({ ...turn, status: 'running' })
  // @ts-expect-error Turn 更新需要预期状态。
  transaction.turns.save(turn)
  // @ts-expect-error 预期状态必须使用既有 protocol 枚举。
  transaction.turns.save(turn, 'finished')
  // @ts-expect-error Item 更新需要旧 lastSeq。
  transaction.items.save(item)
  // @ts-expect-error 幂等记录没有覆盖更新入口。
  transaction.admissions.save({})
  // @ts-expect-error 不能直接删除或改写已提交事件。
  transaction.events.delete('event-1')
  // @ts-expect-error 事务不暴露任意 KV 写入。
  transaction.put('key', {})
  // @ts-expect-error commit 由统一 owner 决定，不能提前手动提交。
  transaction.commit()
  // @ts-expect-error 仓储使用者不拥有共享数据库关闭能力。
  transaction.close()
}

/** 查询不接收自报 Profile、通用事件 cursor 或不完整的目标。 */
export function rejectInvalidReads(view: PersistenceReadView): void {
  // @ts-expect-error 必须同时定位 Thread 和 Turn。
  view.turns.read('turn-1')
  // @ts-expect-error admission 查找必须带 Thread 和持久请求键。
  view.admissions.find('request-1')
  // @ts-expect-error 列表参数不能自行切换 scope 的 Profile。
  view.threads.list({ profileId: 'other-profile' })
  // @ts-expect-error 工具点查只接收 invocationId，归属来自 scope。
  view.toolInvocations.read('invocation-1', 'other-profile')
  view.toolInvocations.readAudit?.({
    auditId: 'audit-1',
    clientId: 'client-1',
    // @ts-expect-error 审计主体只能由可信的持久化范围指定。
    subjectId: 'other',
  })
  // @ts-expect-error 事件页不使用不透明列表 cursor。
  view.events.read({ threadId: 'thread-1', afterSeq: 0, cursor: 'opaque' })
  // @ts-expect-error 历史 cursor 不能使用数字事件序号。
  view.items.history({ threadId: 'thread-1', cursor: 10 })
  // @ts-expect-error 检查点选择必须显式指定投影版本。
  view.checkpoints.latest('thread-1', 10)
}

/** 持久数据和位置均只读，不允许从查询结果修改原状态。 */
export function rejectMutation(
  view: PersistenceReadView,
  position: PersistenceEventPosition,
  admission: PersistedTurnAdmission,
  checkpoint: ThreadProjectionCheckpoint,
  eventPage: Awaited<ReturnType<PersistenceReadView['events']['read']>>,
  historyPage: Awaited<ReturnType<PersistenceReadView['items']['history']>>,
): void {
  // @ts-expect-error 读函数引用只读。
  view.threads.read = async () => null
  // @ts-expect-error 存储分配的位置不能原地改写。
  position.seq = 1
  // @ts-expect-error 原接纳凭据不能随当前状态修改。
  admission.receipt.acceptedSeq = 100
  // @ts-expect-error 幂等输入数组只读。
  admission.request.input.push({ type: 'text', text: '改写' })
  // @ts-expect-error 输入项嵌套内容只读。
  admission.request.input[0].text = '改写'
  // @ts-expect-error 固定配置引用只读。
  admission.configuration.agent.revision = 'latest'
  // @ts-expect-error 有效预算快照只读。
  admission.context.budget.limits.maxSteps = 100
  // @ts-expect-error 检查点 Item 数组只读。
  checkpoint.items.pop()
  // @ts-expect-error 检查点中的 Thread 也只读。
  checkpoint.snapshot.thread.title = '改写'
  // @ts-expect-error 事件页的事实数组只读。
  eventPage.events.pop()
  // @ts-expect-error 事件元数据只读。
  eventPage.events[0].seq = 100
  // @ts-expect-error 历史 Item 的载荷记录只读。
  historyPage.items[0].payload.type = 'assistant_message'
}

/** 执行信号和任意 blob 不能成为已定义持久记录的字段。 */
export function rejectInvalidRecords(
  admission: PersistedTurnAdmission,
  checkpoint: ThreadProjectionCheckpoint,
  signal: AbortSignal,
): void {
  const wrongReceipt = {
    ...admission,
    receipt: { ...admission.receipt, status: 'completed' as const },
  }
  // @ts-expect-error 原接纳凭据只描述 created，不是当前 Turn 快照。
  const changedReceipt: PersistedTurnAdmission = wrongReceipt
  const invalidContext: PersistedTurnAdmission = {
    ...admission,
    context: {
      ...admission.context,
      // @ts-expect-error 生命周期信号不进入持久记录的已知字段。
      signal,
    },
  }
  const genericBlob: ThreadProjectionCheckpoint = {
    ...checkpoint,
    // @ts-expect-error 检查点是明确投影，不是任意 JSON KV 容器。
    state: { arbitrary: true },
  }
  void [changedReceipt, invalidContext, genericBlob]
}

/** 事务回调必须显式决定结果，read 不接受需要写能力的回调。 */
export function rejectInvalidOperations(
  persistence: HarnessPersistence,
  scope: PersistenceScope,
): void {
  // @ts-expect-error 持久化调用不能省略已经解析的 scope。
  persistence.read(async () => 'value')
  // @ts-expect-error scope 必须携带 Host、主体和授权关联。
  persistence.read({ profileId: 'profile-1' }, async () => 'value')
  const readScope: Extract<PersistenceScope, { access: 'read' }> = {
    ...scope,
    access: 'read',
  }
  // @ts-expect-error 只读持久化范围不能调用写事务。
  persistence.write(readScope, async () => ({
    action: 'commit',
    value: 'value',
  }))
  // 持久化读写权限须先收窄，不能通过类型断言跳过。
  if (scope.access !== 'write') return
  // @ts-expect-error 仅返回普通值不足以决定提交还是回滚。
  persistence.write(scope, async () => 'value')
  // @ts-expect-error 没有隐式提交默认值。
  persistence.write(scope, async () => ({ value: 'value' }))
  const writeOnlyRead = async (_transaction: PersistenceTransaction) => 'value'
  // @ts-expect-error strictFunctionTypes 阻止写回调被当成只读回调调用。
  persistence.read(scope, writeOnlyRead)
  // @ts-expect-error 取消选项只接受 AbortSignal。
  persistence.read(scope, async () => 'value', { signal: true })
}

/** 未确认提交的结果不能夹带成功值或事实，主动回滚不能返回非空事件批次。 */
export function rejectInvalidOutcomes(event: HarnessLifecycleEvent): void {
  // @ts-expect-error committed 必须提供已提交结果和事实批次。
  const missingCommit: PersistenceWriteResult<string> = { status: 'committed' }
  // @ts-expect-error 结果未知时不能发布成功值。
  const unknownValue: PersistenceWriteResult<string> = {
    status: 'indeterminate',
    cause: new Error('未知'),
    value: 'done',
  }
  // @ts-expect-error 确认失败也不能返回可广播事实。
  const failedEvents: PersistenceWriteResult<string> = {
    status: 'failed',
    cause: new Error('回滚'),
    events: [],
  }
  // @ts-expect-error 主动回滚必须显式为空批次。
  const rolledEvents: PersistenceWriteResult<string> = {
    status: 'rolled-back',
    value: 'no change',
    events: [event],
  }
  // @ts-expect-error exactOptionalPropertyTypes 拒绝错误分支显式传入 undefined 成功值。
  const undefinedValue: PersistenceWriteResult<string> = {
    status: 'failed',
    cause: null,
    value: undefined,
  }
  // @ts-expect-error 决策只支持明确提交或回滚，不自动重试回调。
  const retry: PersistenceDecision<string> = { action: 'retry', value: 'again' }
  void [
    missingCommit,
    unknownValue,
    failedEvents,
    rolledEvents,
    undefinedValue,
    retry,
  ]
}

/** 明确消费协议页的字段，保留窗口上界与不同 cursor 的原始类型。 */
export function consumePageFields(
  events: EventsReadResult,
  history: HistoryReadResult,
): void {
  const eventBoundary: number | null = events.nextAfterSeq
  const historyCursor: string | null = history.nextCursor
  void [eventBoundary, historyCursor]
}

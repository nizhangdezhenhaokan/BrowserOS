/** 接纳、运行控制和启动恢复共用同事务投影回放/保存及批次读取；不包含 SQL 或派发。 */
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type {
  PersistenceEventPosition,
  PersistenceReadView,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import { EventsReadResultSchema } from '@browseros/harness-protocol/app/event-stream'
import { ThreadItemSchema } from '@browseros/harness-protocol/app/item'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  type Turn,
  TurnSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { CORE_PROJECTOR_VERSION, projectEvent } from '../events/project-event'

/** 只为有限 DTO 提供只读视图，原生句柄不进入本文件。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 先按描述符取字段，不执行 getter，也不遍历尚未剥离的原生句柄。 */
function fields(input: unknown, expected: readonly string[]) {
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Turn 接纳边界要求普通对象')
  const names = Reflect.ownKeys(input)
  if (
    names.length !== expected.length ||
    !expected.every((name) => names.includes(name))
  )
    throw new Error('Turn 接纳字段不匹配')
  const result: Record<string, unknown> = {}
  for (const name of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(input, name)
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
      throw new Error('Turn 接纳字段必须为可枚举数据')
    result[name] = descriptor.value
  }
  return result
}

/** 仅冻结自有 JSON 副本，不冻结调用者或执行取消句柄。 */
function freeze<T>(input: T): T {
  if (input !== null && typeof input === 'object') {
    for (const value of Object.values(input)) freeze(value)
    Object.freeze(input)
  }
  return input
}

/** 可信端口的类型仍须满足有限 JSON；不重新解释其配置/预算业务规则。 */
function copy<T>(input: T): T {
  JsonValueSchema.parse(input)
  return freeze(structuredClone(input))
}

/** 公共窄 Schema 输出字段顺序固定；完整比较输入与可选预算，保留省略语义。 */
function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** 持久查询不能给出零水位暂存行或跨 Profile/Thread 的投影。 */
function captureThread(
  input: unknown,
  principal: ExecutionPrincipal,
  threadId: string,
) {
  const value = ThreadSnapshotSchema.parse(input)
  if (
    value.thread.profileId !== principal.profileId ||
    value.thread.threadId !== threadId ||
    value.throughSeq < 1
  )
    throw new Error('Turn 接纳 Thread 范围或持久水位不一致')
  return freeze(value)
}

/** 接纳、Controller 和恢复共同使用的写确认捕获；null 表示不能信任此确认。 */
export function captureWriteConfirmation(
  input: unknown,
): Record<string, unknown> | null {
  try {
    const tag = Object.getOwnPropertyDescriptor(input, 'status')?.value
    if (!['failed', 'indeterminate', 'committed', 'rolled-back'].includes(tag))
      return null
    // 只读数据属性，不执行 getter，也不遍历带不透明 cause 的对象图。
    return fields(
      input,
      tag === 'failed' || tag === 'indeterminate'
        ? ['status', 'cause']
        : ['status', 'value', 'events'],
    )
  } catch {
    return null
  }
}

/** 从最近检查点回放固定后缀；分页不能漏序、换上界或把摘要当内部历史。 */
export async function loadProjection(
  view: PersistenceReadView,
  thread: ReadonlyData<ThreadSnapshot>,
  checkOwner: () => void,
): Promise<ThreadProjectionCheckpoint> {
  const { threadId, profileId } = thread.thread
  const found = await view.checkpoints.latest(
    threadId,
    thread.throughSeq,
    CORE_PROJECTOR_VERSION,
  )
  checkOwner()
  let state: ThreadProjectionCheckpoint | null = null
  if (found !== null) {
    const data = copy(found)
    fields(data, ['projectorVersion', 'snapshot', 'turns', 'items'])
    if (
      data.projectorVersion !== CORE_PROJECTOR_VERSION ||
      data.snapshot.throughSeq > thread.throughSeq
    )
      throw new Error('接纳检查点版本或上界不匹配')
    state = {
      projectorVersion: data.projectorVersion,
      snapshot: captureThread(
        data.snapshot,
        { profileId, subjectId: '' },
        threadId,
      ),
      turns: data.turns.map((turn) => TurnSchema.parse(turn)),
      items: data.items.map((item) => ThreadItemSchema.parse(item)),
    }
  }
  let afterSeq = state?.snapshot.throughSeq ?? 0
  const seen = new Set<string>()
  while (afterSeq < thread.throughSeq) {
    checkOwner()
    const page = EventsReadResultSchema.parse(
      await view.events.read({
        threadId,
        afterSeq,
        throughSeq: thread.throughSeq,
      }),
    )
    checkOwner()
    if (
      page.profileId !== profileId ||
      page.threadId !== threadId ||
      page.afterSeq !== afterSeq ||
      page.throughSeq !== thread.throughSeq
    )
      throw new Error('接纳事件页改变固定读取窗口')
    for (const event of page.events) {
      if (event.seq !== afterSeq + 1 || seen.has(event.eventId))
        throw new Error('接纳事件后缀缺序或重复')
      seen.add(event.eventId)
      state = projectEvent(state, event)
      afterSeq = event.seq
    }
    if (page.nextAfterSeq === null) {
      if (afterSeq !== thread.throughSeq)
        throw new Error('接纳事件后缀未到达固定上界')
    } else if (page.nextAfterSeq !== afterSeq || page.events.length === 0) {
      throw new Error('接纳事件页必须连续推进')
    }
  }
  if (
    state === null ||
    !same(ThreadSnapshotSchema.parse(state.snapshot), thread)
  )
    throw new Error('接纳检查点/后缀与当前 Thread 投影不一致')
  // 下一次 projectEvent 会继续校验完整 Turn/Item 关联，不另造投影验证算法。
  return state
}

/** 常规写入只演算目标 Turn。旧持久化适配器仍可从完整检查点回放。 */
export async function loadTurnProjection(
  tx: PersistenceTransaction,
  thread: ReadonlyData<ThreadSnapshot>,
  turnId: string,
  checkOwner: () => void,
): Promise<ThreadProjectionCheckpoint> {
  if (!tx.readTurnProjection) return loadProjection(tx, thread, checkOwner)
  const { turns, items } = await tx.readTurnProjection(
    thread.thread.threadId,
    turnId,
  )
  checkOwner()
  return {
    projectorVersion: CORE_PROJECTOR_VERSION,
    snapshot: thread,
    turns,
    items,
  }
}

/** 核对每个 append 的分配位置与原样回传；同步工厂最多执行一次。 */
export async function appendLifecycleFact(
  transaction: PersistenceTransaction,
  thread: ReadonlyData<ThreadSnapshot>,
  expected: number,
  create: (position: PersistenceEventPosition) => HarnessLifecycleEvent,
) {
  let created: HarnessLifecycleEvent | undefined
  let calls = 0
  const returned = await transaction.events.append(
    thread.thread.threadId,
    expected,
    (position) => {
      if (++calls !== 1) throw new Error('接纳事件工厂不能重跑')
      const data = copy(position)
      fields(data, [
        'schemaVersion',
        'eventId',
        'profileId',
        'threadId',
        'seq',
        'occurredAt',
      ])
      if (
        data.profileId !== thread.thread.profileId ||
        data.threadId !== thread.thread.threadId ||
        data.seq !== expected + 1
      )
        throw new Error('接纳事件分配位置与目标/日志头不一致')
      created = freeze(HarnessLifecycleEventSchema.parse(create(data)))
      // 工厂只能补充业务字段，不能调整 Storage 已分配的时间、身份或版本。
      if (
        !Object.keys(data).every((name) =>
          same(Reflect.get(created as object, name), Reflect.get(data, name)),
        )
      )
        throw new Error('事件工厂不能改写持久化分配位置')
      return created
    },
  )
  const event = HarnessLifecycleEventSchema.parse(returned)
  if (calls !== 1 || created === undefined || !same(created, event))
    throw new Error('接纳 append 必须原样返回本次事实')
  return event
}

/** 从 Controller 原逻辑提取：调用方已核对同一目标 Turn，投影与事实仍在原事务内保存。 */
export async function saveTurnProjection(
  tx: PersistenceTransaction,
  before: ThreadProjectionCheckpoint,
  state: ThreadProjectionCheckpoint,
  original: Readonly<Turn>,
  updated: Readonly<Turn>,
  events: readonly ReadonlyData<HarnessLifecycleEvent>[],
) {
  if (!same(original, updated)) {
    await tx.turns.save(updated, original.status)
    // 正常退出和旧 Host 恢复使用同一终态事务关闭遗留待答项。
    if (isTerminalTurnStatus(updated.status))
      await tx.writeQuestions?.closeForTurn(
        { threadId: updated.threadId, turnId: updated.turnId },
        updated.status === 'cancelled' ? 'cancelled' : 'interrupted',
      )
  }
  // 同一 Item 可在批次内多次变动，只写入一次最终投影。
  const changed = new Set(
    events.flatMap((event) =>
      'itemId' in event && event.type.startsWith('item/') ? [event.itemId] : [],
    ),
  )
  for (const itemId of changed) {
    const item = state.items.find((value) => value.itemId === itemId)
    if (!item) throw new Error('追加的 Item 事实缺少最终投影')
    const old = before.items.find((value) => value.itemId === itemId)
    if (old) await tx.items.save(item, old.lastSeq)
    else await tx.items.insert(item)
  }
  await tx.threads.save(state.snapshot, before.snapshot.throughSeq)
  if (!tx.readTurnProjection) await tx.checkpoints.insert(state)
}

/** 原 Controller 的固定批次读取；现在恢复核对也实际消费，不以空观察证明回滚。 */
export async function readLifecycleBatch(
  view: PersistenceReadView,
  scope: { readonly profileId: string; readonly threadId: string },
  afterSeq: number,
  throughSeq: number,
  checkOwner: () => void,
) {
  const events: HarnessLifecycleEvent[] = []
  while (afterSeq < throughSeq) {
    checkOwner()
    const page = EventsReadResultSchema.parse(
      await view.events.read({
        threadId: scope.threadId,
        afterSeq,
        throughSeq,
      }),
    )
    checkOwner()
    if (
      page.profileId !== scope.profileId ||
      page.threadId !== scope.threadId ||
      page.afterSeq !== afterSeq ||
      page.throughSeq !== throughSeq
    )
      throw new Error('提交核对改变了原批次窗口')
    for (const event of page.events) {
      if (event.seq !== afterSeq + 1) throw new Error('提交核对事件缺序')
      events.push(HarnessLifecycleEventSchema.parse(event))
      afterSeq = event.seq
    }
    if (page.nextAfterSeq === null) break
    if (page.nextAfterSeq !== afterSeq || page.events.length === 0)
      throw new Error('提交核对分页不推进')
  }
  return events
}

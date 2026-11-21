/**
 * 逐条投影 Thread 元数据、水位与逻辑活跃槽位，保持输入不变。
 * Turn 变化复用既有投影器；实际互斥、退出和耐久提交仍由 Controller/Storage 实现。
 */

import {
  type Thread,
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  type TurnSnapshot,
  TurnSnapshotSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  HARNESS_LIFECYCLE_EVENT_TYPES,
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
  type ThreadCreatedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import { occupiesActiveTurnSlot } from '../../state/turn-state'
import { projectTurnEvent, type TurnProjectionEvent } from './turn-projector'

/** 接受仓储返回的嵌套只读事实，尤其保留数组只读性；校验仍由协议 Schema 完成。 */
type ReadonlyData<T> = T extends readonly (infer TItem)[]
  ? readonly ReadonlyData<TItem>[]
  : T extends object
    ? { readonly [TKey in keyof T]: ReadonlyData<T[TKey]> }
    : T

/** 复用完整已知事件联合，不重新定义事件格式或为未来事件提供回退。 */
export type ThreadProjectionEvent = ReadonlyData<HarnessLifecycleEvent>

/** 暂存的零水位 Thread 与创建事实必须具有完全相同的元数据。 */
const initialThreadFields = [
  'threadId',
  'profileId',
  'agentDefinitionId',
  'driver',
  'title',
  'archived',
  'createdAt',
  'updatedAt',
] as const satisfies readonly (keyof Thread)[]

/** 初始化只接受创建事实；支持同事务中尚未应用首个事实的零水位行。 */
function createSnapshot(
  previous: ThreadSnapshot | null,
  fact: ThreadCreatedEvent,
): ThreadSnapshot {
  const next = fact.payload.thread
  if (previous !== null) {
    for (const field of initialThreadFields) {
      if (previous.thread[field] !== next[field]) {
        throw new Error(`Thread 创建不能改写暂存字段：${field}`)
      }
    }
    const before = previous.thread.origin
    const after = next.origin
    if (
      before.type !== after.type ||
      (before.type === 'delegation' &&
        after.type === 'delegation' &&
        (before.delegationId !== after.delegationId ||
          before.parentThreadId !== after.parentThreadId))
    ) {
      throw new Error('Thread 创建不能改写暂存来源')
    }
  }
  return ThreadSnapshotSchema.parse({
    thread: next,
    activeTurnId: null,
    throughSeq: fact.seq,
  })
}

/** 只有同一边界的准确 Turn 前态通过迁移校验后，才能改变逻辑槽位。 */
function projectActiveTurn(
  previous: ThreadSnapshot,
  fact: TurnProjectionEvent,
  previousTurn: ReadonlyData<TurnSnapshot> | null,
): ThreadSnapshot['activeTurnId'] {
  if (fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED) {
    if (previous.activeTurnId !== null) {
      throw new Error('Thread 已有活跃 Turn，不能再次接纳')
    }
  } else if (previous.activeTurnId !== fact.turnId) {
    throw new Error('Turn 事实必须匹配 Thread 当前活跃执行')
  }
  if (fact.payload.turn.driver !== previous.thread.driver) {
    throw new Error('Turn Driver 必须匹配 Thread 绑定')
  }
  const prior =
    previousTurn === null ? null : TurnSnapshotSchema.parse(previousTurn)
  if (prior !== null && prior.throughSeq !== previous.throughSeq) {
    throw new Error('Thread 与 Turn 前态必须来自同一读取边界')
  }
  const next = projectTurnEvent(
    {
      profileId: previous.thread.profileId,
      threadId: previous.thread.threadId,
    },
    prior,
    fact,
  )
  return occupiesActiveTurnSlot(next.turn.status) ? next.turn.turnId : null
}

/**
 * 应用完整 Thread 流中的下一条已知事实，返回独立 ThreadSnapshot。
 * previousTurn 对应本条 Turn 事实的既有记录，创建时不存在则传 null。
 * 其他事实不得携带 Turn 前态；Item/审批/委派的领域一致性由各自投影器核对。
 */
export function projectThreadEvent(
  current: ReadonlyData<ThreadSnapshot> | null,
  event: ThreadProjectionEvent,
  previousTurn: ReadonlyData<TurnSnapshot> | null = null,
): ThreadSnapshot {
  // 在读取 type、范围或水位前，先拒绝 getter、隐藏属性、未知字段与未来格式。
  const fact = HarnessLifecycleEventSchema.parse(event)
  const previous = current === null ? null : ThreadSnapshotSchema.parse(current)
  if (previous === null || previous.throughSeq === 0) {
    if (fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.THREAD_CREATED) {
      throw new Error('缺少 Thread 创建事实，不能推进事件流')
    }
    if (previousTurn !== null) {
      throw new Error('Thread 创建不能携带 Turn 前态')
    }
    return createSnapshot(previous, fact)
  }
  if (fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.THREAD_CREATED) {
    throw new Error('已有 Thread 不能重复创建')
  }
  if (
    fact.profileId !== previous.thread.profileId ||
    fact.threadId !== previous.thread.threadId
  ) {
    throw new Error('Thread 事实与当前快照范围不一致')
  }
  // 最大值时先短路，避免计算出不安全的下一序号。
  if (
    previous.throughSeq === Number.MAX_SAFE_INTEGER ||
    fact.seq !== previous.throughSeq + 1
  ) {
    throw new Error('Thread 事实序号必须连续且不能重复或倒序')
  }
  let activeTurnId = previous.activeTurnId
  switch (fact.type) {
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STATUS_CHANGED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED:
      activeTurnId = projectActiveTurn(previous, fact, previousTurn)
      break
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_UPDATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_COMPLETED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_REQUESTED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_DECIDED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_EXPIRED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_CANCELLED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_SETTLED:
      if (previousTurn !== null) {
        throw new Error('只有 Turn 事实可以携带 Turn 前态')
      }
      break
    default:
      throw new Error('Thread 投影器不支持此事件类型')
  }
  const activityAt = Date.parse(fact.occurredAt)
  if (!Number.isSafeInteger(activityAt)) {
    throw new Error('Thread 活动时间不能转换为安全整数毫秒')
  }
  return ThreadSnapshotSchema.parse({
    thread: {
      ...previous.thread,
      // 显示时间保留已知最大值；排序和连续性仍只由 seq 决定。
      updatedAt: Math.max(previous.thread.updatedAt, activityAt),
    },
    activeTurnId,
    throughSeq: fact.seq,
  })
}

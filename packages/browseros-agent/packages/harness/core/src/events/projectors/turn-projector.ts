/**
 * 将一条 Turn 生命周期事实应用到既有快照，保持输入不变。
 * 本文件不提交事务、不判断真实等待或退出，也不推进完整 Thread 事件流。
 */

import {
  type Turn,
  type TurnSnapshot,
  TurnSnapshotSchema,
} from '@browseros/harness-protocol/app/turn'
import type { HarnessEventEnvelope } from '@browseros/harness-protocol/events/envelope'
import {
  HARNESS_LIFECYCLE_EVENT_TYPES,
  HarnessLifecycleEventSchema,
  type TurnCreatedEvent,
  type TurnSettledEvent,
  type TurnStartedEvent,
  type TurnStatusChangedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { canTransitionTurnStatus } from '../../state/turn-state'

/** 调用 owner 确定的投影范围；标签匹配不代表已经完成访问授权。 */
export type TurnProjectionScope = Readonly<
  Pick<HarnessEventEnvelope, 'profileId' | 'threadId'>
>

/** 只组合 protocol 已有事实类型，不重新声明事件或载荷。 */
export type TurnProjectionEvent =
  | TurnCreatedEvent
  | TurnStartedEvent
  | TurnStatusChangedEvent
  | TurnSettledEvent

/** 接纳后固定的公共字段，后续完整载荷不能借状态更新改写它们。 */
const fixedTurnFields = [
  'threadId',
  'turnId',
  'clientRequestId',
  'driver',
  'acceptedSeq',
  'createdAt',
] as const satisfies readonly (keyof Turn)[]

/** 校验并捕获两项范围标签，避免读取 getter 或继续持有原始可变范围对象。 */
function captureScope(scope: TurnProjectionScope): TurnProjectionScope {
  const value = JsonValueSchema.parse(scope)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Turn 投影范围必须是对象')
  }
  const profileId = Object.getOwnPropertyDescriptor(value, 'profileId')?.value
  const threadId = Object.getOwnPropertyDescriptor(value, 'threadId')?.value
  if (
    Object.keys(value).length !== 2 ||
    typeof profileId !== 'string' ||
    profileId.length === 0 ||
    typeof threadId !== 'string' ||
    threadId.length === 0
  ) {
    throw new Error('Turn 投影范围只接受非空 Profile 和 Thread 标签')
  }
  return { profileId, threadId }
}

/** 先复用完整协议校验，再读取判别字段；其他生命周期事实交给各自投影器。 */
function parseTurnEvent(event: TurnProjectionEvent): TurnProjectionEvent {
  const fact = HarnessLifecycleEventSchema.parse(event)
  switch (fact.type) {
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STATUS_CHANGED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED:
      return fact
    default:
      throw new Error('Turn 投影器只接受四类 Turn 生命周期事实')
  }
}

/** 对已经解析的前态和事实核对历史约束，不修改它们。 */
function assertTurnUpdate(
  previous: TurnSnapshot,
  fact: TurnProjectionEvent,
): void {
  const next = fact.payload.turn
  if (fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED) {
    throw new Error('已有 Turn 不能重复创建')
  }
  if (previous.turn.acceptedSeq < 2) {
    throw new Error('Turn 接纳不能占用 Thread 创建序号')
  }
  for (const field of fixedTurnFields) {
    if (previous.turn[field] !== next[field]) {
      throw new Error(`Turn 固定字段不能改变：${field}`)
    }
  }
  // throughSeq 是整个 Thread 的快照边界，不是最近一条 Turn 事实的序号。
  if (fact.seq <= previous.throughSeq) {
    throw new Error('Turn 事实必须晚于当前快照边界')
  }
  if (fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED) {
    if (previous.turn.status !== 'created') {
      throw new Error('只有 created Turn 可以应用首次开始事实')
    }
  } else {
    if (previous.turn.status === 'created' && next.status === 'running') {
      throw new Error('首次 running 必须使用 turn/started 事实')
    }
    if (next.startedAt !== previous.turn.startedAt) {
      throw new Error('首次开始之外不能改写 Turn 开始时间')
    }
  }
  if (!canTransitionTurnStatus(previous.turn.status, next.status)) {
    throw new Error('Turn 状态迁移不合法')
  }
}

/**
 * 生成位于本次事实边界的独立 TurnSnapshot，非法输入或历史冲突直接抛错。
 * current 必须来自同一可信范围；其 DTO 不含 Profile，无法独立证明原读取归属。
 * Turn 事实之间允许穿插其他事件，全 Thread 连续性及去重由外层聚合入口负责。
 */
export function projectTurnEvent(
  scope: TurnProjectionScope,
  current: Readonly<TurnSnapshot> | null,
  event: TurnProjectionEvent,
): TurnSnapshot {
  const target = captureScope(scope)
  const fact = parseTurnEvent(event)
  if (
    fact.profileId !== target.profileId ||
    fact.threadId !== target.threadId
  ) {
    throw new Error('Turn 事实与投影范围不一致')
  }
  // Schema 返回独立副本；后续比较不再读取调用者的原始快照或事件。
  const previous = current === null ? null : TurnSnapshotSchema.parse(current)
  if (previous === null) {
    if (fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED) {
      throw new Error('缺少 Turn 创建事实，不能补造前态')
    }
  } else {
    assertTurnUpdate(previous, fact)
  }
  // 返回值仍复用公共快照 Schema；事实时间戳不被用作全局排序或自动补时。
  return TurnSnapshotSchema.parse({
    turn: fact.payload.turn,
    throughSeq: fact.seq,
  })
}

/** 协调同一 Thread 的公共投影；只返回新检查点，不写仓储或触发执行。 */
import type { ThreadProjectionCheckpoint } from '@browseros/harness-core-api/ports/persistence'
import {
  type ThreadItem,
  ThreadItemSchema,
} from '@browseros/harness-protocol/app/item'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  type Turn,
  TurnSnapshotSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  HARNESS_LIFECYCLE_EVENT_TYPES,
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { occupiesActiveTurnSlot } from '../state/turn-state'
import { projectItemEvent } from './projectors/item-projector'
import {
  projectThreadEvent,
  type ThreadProjectionEvent,
} from './projectors/thread-projector'
import { projectTurnEvent } from './projectors/turn-projector'

/** 公共投影算法版本，独立于事件 schemaVersion、应用协议及数据库迁移。 */
export const CORE_PROJECTOR_VERSION = 1 as const

/** 本次调用私有的可变副本，不能与调用者或仓储数据共享引用。 */
interface ProjectionState {
  projectorVersion: number
  snapshot: ThreadSnapshot
  turns: Turn[]
  items: ThreadItem[]
}

/** 核对完整前态中的 Turn 范围、创建身份及唯一活跃执行。 */
function assertTurns(state: ProjectionState, creationSeqs: Set<number>): void {
  const ids = new Set<string>()
  const requests = new Set<string>()
  let active: string | null = null
  for (const turn of state.turns) {
    if (
      turn.threadId !== state.snapshot.thread.threadId ||
      turn.driver !== state.snapshot.thread.driver ||
      turn.acceptedSeq < 2 ||
      ids.has(turn.turnId) ||
      requests.has(turn.clientRequestId) ||
      creationSeqs.has(turn.acceptedSeq)
    )
      throw new Error('检查点 Turn 范围、绑定或接纳身份冲突')
    ids.add(turn.turnId)
    requests.add(turn.clientRequestId)
    creationSeqs.add(turn.acceptedSeq)
    if (occupiesActiveTurnSlot(turn.status)) {
      if (active !== null) throw new Error('检查点不能包含多个活跃 Turn')
      active = turn.turnId
    }
  }
  if (active !== state.snapshot.activeTurnId)
    throw new Error('检查点活跃槽位与 Turn 前态不一致')
}

/** 同一实际调用或审批只对应一张同类卡片；两个身份空间独立核对。 */
function assertItemDomainIdentities(items: readonly ThreadItem[]): void {
  const invocationIds = new Set<string>()
  const approvalIds = new Set<string>()
  for (const { payload } of items) {
    if (payload.type === 'tool_call') {
      if (invocationIds.has(payload.invocationId)) {
        throw new Error('同一 invocationId 不能绑定多个工具 Item')
      }
      invocationIds.add(payload.invocationId)
    }
    if (payload.type === 'approval') {
      if (approvalIds.has(payload.request.approvalId)) {
        throw new Error('同一 approvalId 不能绑定多个审批 Item')
      }
      approvalIds.add(payload.request.approvalId)
    }
  }
}

/** Item 创建顺序及执行关联来自同一全流边界，lastSeq 仍保留其自身含义。 */
function assertItems(state: ProjectionState, creationSeqs: Set<number>): void {
  const ids = new Set<string>()
  const turns = new Map(state.turns.map((turn) => [turn.turnId, turn]))
  let lastCreatedSeq = 1
  for (const item of state.items) {
    if (
      item.profileId !== state.snapshot.thread.profileId ||
      item.threadId !== state.snapshot.thread.threadId ||
      item.createdSeq <= lastCreatedSeq ||
      item.lastSeq > state.snapshot.throughSeq ||
      ids.has(item.itemId) ||
      creationSeqs.has(item.createdSeq)
    )
      throw new Error('检查点 Item 范围、顺序或事件边界冲突')
    if (item.turnId !== null) {
      const turn = turns.get(item.turnId)
      if (turn === undefined || item.createdSeq <= turn.acceptedSeq) {
        throw new Error('检查点 Item 必须关联此前接纳的真实 Turn')
      }
    }
    ids.add(item.itemId)
    creationSeqs.add(item.createdSeq)
    lastCreatedSeq = item.createdSeq
  }
  assertItemDomainIdentities(state.items)
}

/** 仅校验既有检查点和公共一致性，不迁移旧版本或补造缺失历史。 */
function captureCheckpoint(
  current: ThreadProjectionCheckpoint,
): ProjectionState {
  // 先检查整个对象图，再读取外层字段，避免 getter 或稀疏数组被提前消费。
  const value = JsonValueSchema.parse(current)
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4 ||
    !['projectorVersion', 'snapshot', 'turns', 'items'].every((key) =>
      Object.hasOwn(value, key),
    )
  )
    throw new Error('检查点只接受版本、Thread 快照及完整 Turn/Item 数组')
  if (value.projectorVersion !== CORE_PROJECTOR_VERSION)
    throw new Error('不支持此公共投影算法版本')
  if (!Array.isArray(value.turns) || !Array.isArray(value.items))
    throw new Error('检查点必须包含完整 Turn/Item 数组')
  const snapshot = ThreadSnapshotSchema.parse(value.snapshot)
  const state: ProjectionState = {
    projectorVersion: CORE_PROJECTOR_VERSION,
    snapshot,
    turns: value.turns.map(
      (turn) =>
        TurnSnapshotSchema.parse({ turn, throughSeq: snapshot.throughSeq })
          .turn,
    ),
    items: value.items.map((item) => ThreadItemSchema.parse(item)),
  }
  const creationSeqs = new Set([1])
  assertTurns(state, creationSeqs)
  assertItems(state, creationSeqs)
  return state
}

/** 所有显式 Turn 引用须已接纳；时间戳不用于推断缺失身份或前态。 */
function assertTurnReference(
  state: ProjectionState,
  fact: Exclude<HarnessLifecycleEvent, { type: 'thread/created' }>,
): void {
  if (
    fact.turnId !== undefined &&
    !state.turns.some((turn) => turn.turnId === fact.turnId)
  ) {
    throw new Error('事实引用的 Turn 尚不存在')
  }
}

/** 扁平公开绑定已经过协议解析，按字段比较而不依赖属性顺序。 */
function assertBinding(before: object, after: object): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (Reflect.get(before, key) !== Reflect.get(after, key))
      throw new Error(`领域事实与 Item 原绑定不一致：${key}`)
  }
}

/** 审批与委派事实只核对已存在的公开引用，不推导卡片状态或消费授权。 */
function assertDomainReference(
  state: ProjectionState,
  fact: Extract<HarnessLifecycleEvent, { itemId: string; turnId: string }>,
): void {
  const item = state.items.find((entry) => entry.itemId === fact.itemId)
  if (item === undefined || item.turnId !== fact.turnId)
    throw new Error('领域事实必须引用已存在且执行一致的 Item')
  switch (fact.type) {
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_REQUESTED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_EXPIRED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_CANCELLED:
      if (item.payload.type !== 'approval')
        throw new Error('审批事实必须引用审批 Item')
      assertBinding(item.payload.request, fact.payload.approval)
      return
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_DECIDED:
      if (item.payload.type !== 'approval')
        throw new Error('审批事实必须引用审批 Item')
      if (
        item.payload.request.approvalId !== fact.payload.result.approvalId ||
        item.payload.request.invocationId !== fact.payload.result.invocationId
      ) {
        throw new Error('审批决定与原卡片调用不一致')
      }
      if (
        fact.payload.result.decidedAt < item.payload.request.requestedAt ||
        fact.payload.result.decidedAt >= item.payload.request.expiresAt
      ) {
        throw new Error('审批决定时间必须位于原请求有效区间')
      }
      if (item.payload.resolution !== null)
        assertBinding(item.payload.resolution, fact.payload.result)
      return
    case HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_SETTLED:
      if (
        item.payload.type !== 'tool_call' ||
        item.payload.invocationId !== fact.payload.invocationId
      )
        throw new Error('委派事实必须引用原工具调用 Item')
      // 公开卡片可能尚未带出首次委派引用，完整关联仍须由私有委派仓储核对。
      if (item.payload.delegation !== undefined)
        assertBinding(item.payload.delegation, fact.payload.delegation)
      return
    default:
      throw new Error('此事实不属于审批或委派引用')
  }
}

/**
 * 将完整 Thread 流的下一条事实应用到公共检查点，失败时不改变任何输入。
 * 回放使用完整前态。增量写入可提供本批涉及的行和活跃槽位，持久层负责跨批次的
 * 唯一性、归属和完整快照物化。函数本身不证明事件 ID 唯一性或耐久提交。
 */
export function projectEvent(
  current: ThreadProjectionCheckpoint | null,
  event: ThreadProjectionEvent,
): ThreadProjectionCheckpoint {
  const fact = HarnessLifecycleEventSchema.parse(event)
  if (current === null) {
    return {
      projectorVersion: CORE_PROJECTOR_VERSION,
      snapshot: projectThreadEvent(null, fact),
      turns: [],
      items: [],
    }
  }
  const next = captureCheckpoint(current)
  const previousSnapshot = next.snapshot
  switch (fact.type) {
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STATUS_CHANGED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED: {
      const index = next.turns.findIndex((turn) => turn.turnId === fact.turnId)
      const turn = next.turns[index]
      const previousTurn =
        turn === undefined
          ? null
          : { turn, throughSeq: previousSnapshot.throughSeq }
      next.snapshot = projectThreadEvent(previousSnapshot, fact, previousTurn)
      const projected = projectTurnEvent(
        {
          profileId: next.snapshot.thread.profileId,
          threadId: next.snapshot.thread.threadId,
        },
        previousTurn,
        fact,
      ).turn
      if (index < 0) {
        if (
          next.turns.some(
            (entry) => entry.clientRequestId === projected.clientRequestId,
          )
        )
          throw new Error('接纳请求身份已被其他 Turn 使用')
        next.turns.push(projected)
      } else next.turns[index] = projected
      break
    }
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_UPDATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_COMPLETED: {
      next.snapshot = projectThreadEvent(previousSnapshot, fact)
      assertTurnReference(next, fact)
      const index = next.items.findIndex((item) => item.itemId === fact.itemId)
      const projected = projectItemEvent(next.items[index] ?? null, fact)
      if (index < 0) next.items.push(projected)
      else next.items[index] = projected
      // 在返回新水位前核对全量卡片，不能靠更换 Item ID 绕过原领域身份。
      assertItemDomainIdentities(next.items)
      break
    }
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_REQUESTED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_DECIDED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_EXPIRED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_CANCELLED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_SETTLED:
      next.snapshot = projectThreadEvent(previousSnapshot, fact)
      assertTurnReference(next, fact)
      assertDomainReference(next, fact)
      break
    case HARNESS_LIFECYCLE_EVENT_TYPES.THREAD_CREATED:
      next.snapshot = projectThreadEvent(previousSnapshot, fact)
      break
    default: {
      // 协议增加事实时，编译检查要求显式分派，不能静默漏掉未来事件。
      const unsupported: never = fact
      throw new Error(`公共投影不支持此事实：${String(unsupported)}`)
    }
  }
  return next
}

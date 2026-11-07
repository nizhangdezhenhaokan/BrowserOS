import { z } from 'zod'
import {
  ApprovalRespondResultSchema,
  PendingApprovalSchema,
} from '../app/approval'
import {
  DelegationReferenceSchema,
  ItemErrorSchema,
  type ItemPayload,
  ThreadItemSchema,
} from '../app/item'
import { ThreadSchema } from '../app/thread'
import {
  isTerminalTurnStatus,
  TurnSchema,
  TurnTerminalStatusSchema,
} from '../app/turn'
import { JsonValueSchema } from '../rpc/schema'
import { HarnessEventEnvelopeShape, ThreadEventSeqSchema } from './envelope'

/** 首期已知持久事件名，不与同名或相近的 RPC 方法混用。 */
export const HARNESS_LIFECYCLE_EVENT_TYPES = {
  THREAD_CREATED: 'thread/created',
  TURN_CREATED: 'turn/created',
  TURN_STARTED: 'turn/started',
  TURN_STATUS_CHANGED: 'turn/status_changed',
  TURN_SETTLED: 'turn/settled',
  ITEM_CREATED: 'item/created',
  ITEM_UPDATED: 'item/updated',
  ITEM_TEXT_DELTA: 'item/text_delta',
  ITEM_COMPLETED: 'item/completed',
  APPROVAL_REQUESTED: 'approval/requested',
  APPROVAL_DECIDED: 'approval/decided',
  APPROVAL_EXPIRED: 'approval/expired',
  APPROVAL_CANCELLED: 'approval/cancelled',
  DELEGATION_CREATED: 'delegation/created',
  DELEGATION_SETTLED: 'delegation/settled',
} as const

/** 已知事件名称校验，未知控制事件不能静默跳过。 */
export const HarnessLifecycleEventTypeSchema = z.enum(
  HARNESS_LIFECYCLE_EVENT_TYPES,
)

/** 已知事件名称类型。 */
export type HarnessLifecycleEventType = z.infer<
  typeof HarnessLifecycleEventTypeSchema
>

/** 首期序号 1 专属 Thread 创建，后续事实及其执行/Item 引用从 2 开始。 */
const threadActivitySeqSchema = ThreadEventSeqSchema.min(2)

/** 线程事件不携带执行或 Item 关联。 */
const threadEventShape = {
  ...HarnessEventEnvelopeShape,
  turnId: z.never().exactOptional(),
  itemId: z.never().exactOptional(),
}

/** 执行事件必须定位 Turn，不把某个 Item 当成整个执行。 */
const turnEventShape = {
  ...HarnessEventEnvelopeShape,
  seq: threadActivitySeqSchema,
  turnId: z.string().min(1),
  itemId: z.never().exactOptional(),
}

/** Item 事件必须定位展示单元，Turn 关联按实际 Item 核对。 */
const itemEventShape = {
  ...HarnessEventEnvelopeShape,
  seq: threadActivitySeqSchema,
  itemId: z.string().min(1),
}

/** 审批、实时文本和本地委派必须定位实际 Turn 与 Item。 */
const executionItemEventShape = {
  ...itemEventShape,
  turnId: z.string().min(1),
}

/** 持久线程的首个创建事实，包括内部委派线程。 */
export const ThreadCreatedEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...threadEventShape,
    type: z.literal(HARNESS_LIFECYCLE_EVENT_TYPES.THREAD_CREATED),
    payload: z.strictObject({ thread: ThreadSchema }),
  }),
)
  .refine(
    (event) =>
      event.profileId === event.payload.thread.profileId &&
      event.threadId === event.payload.thread.threadId,
    {
      path: ['payload', 'thread'],
      error: '线程创建事实与 envelope 的归属不一致',
    },
  )
  .refine((event) => event.seq === 1, {
    path: ['seq'],
    error: '线程创建必须是该 Thread 的首个事件',
  })

/** 线程创建事件类型。 */
export type ThreadCreatedEvent = z.infer<typeof ThreadCreatedEventSchema>

/** 复用执行 DTO 并核对执行范围，具体标签再限定状态和接纳序号。 */
function createTurnEventSchema<const TType extends string>(type: TType) {
  return JsonValueSchema.pipe(
    z.strictObject({
      ...turnEventShape,
      type: z.literal(type),
      payload: z.strictObject({ turn: TurnSchema }),
    }),
  )
    .refine(
      (event) =>
        event.threadId === event.payload.turn.threadId &&
        event.turnId === event.payload.turn.turnId,
      { path: ['payload', 'turn'], error: '执行事实与 envelope 的目标不一致' },
    )
    .refine((event) => event.payload.turn.acceptedSeq > 1, {
      path: ['payload', 'turn', 'acceptedSeq'],
      error: '执行接纳不能占用 Thread 创建序号',
    })
}

/** 接纳事实，输入和幂等记录须在同一事务中持久保存。 */
export const TurnCreatedEventSchema = createTurnEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED,
).refine(
  (event) =>
    event.payload.turn.status === 'created' &&
    event.payload.turn.acceptedSeq === event.seq,
  {
    path: ['payload', 'turn'],
    error: '接纳事件必须携带 created 状态和自身接纳序号',
  },
)

/** 执行接纳事件类型。 */
export type TurnCreatedEvent = z.infer<typeof TurnCreatedEventSchema>

/** 首次开始运行，不能早于或复用接纳事实的序号。 */
export const TurnStartedEventSchema = createTurnEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STARTED,
).refine(
  (event) =>
    event.payload.turn.status === 'running' &&
    event.payload.turn.acceptedSeq < event.seq,
  { path: ['payload', 'turn'], error: '开始事件必须是接纳之后的 running 状态' },
)

/** 执行开始事件类型。 */
export type TurnStartedEvent = z.infer<typeof TurnStartedEventSchema>

/** 等待、恢复运行或取消中的状态事实，真实迁移仍由控制器核对。 */
export const TurnStatusChangedEventSchema = createTurnEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.TURN_STATUS_CHANGED,
).refine(
  (event) =>
    ['running', 'waiting_approval', 'waiting_remote', 'cancelling'].includes(
      event.payload.turn.status,
    ) && event.payload.turn.acceptedSeq < event.seq,
  { path: ['payload', 'turn'], error: '状态变化只接受接纳后的活跃执行状态' },
)

/** 活跃执行状态变化事件类型。 */
export type TurnStatusChangedEvent = z.infer<
  typeof TurnStatusChangedEventSchema
>

/** 统一记录四种终态，settled 不等同正常 completed。 */
export const TurnSettledEventSchema = createTurnEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.TURN_SETTLED,
).refine(
  (event) =>
    isTerminalTurnStatus(event.payload.turn.status) &&
    event.payload.turn.acceptedSeq < event.seq,
  { path: ['payload', 'turn'], error: '结算事件必须携带接纳之后的明确终态' },
)

/** 执行结算事件类型。 */
export type TurnSettledEvent = z.infer<typeof TurnSettledEventSchema>

/** 完整 Item 事件统一核对归属、可空执行关联及本次应用序号。 */
function createItemEventSchema<const TType extends string>(type: TType) {
  return JsonValueSchema.pipe(
    z.strictObject({
      ...itemEventShape,
      type: z.literal(type),
      payload: z.strictObject({ item: ThreadItemSchema }),
    }),
  )
    .refine(
      (event) =>
        event.profileId === event.payload.item.profileId &&
        event.threadId === event.payload.item.threadId &&
        event.itemId === event.payload.item.itemId &&
        event.turnId === (event.payload.item.turnId ?? undefined),
      {
        path: ['payload', 'item'],
        error: 'Item 事实与 envelope 的执行范围不一致',
      },
    )
    .refine((event) => event.payload.item.lastSeq === event.seq, {
      path: ['payload', 'item', 'lastSeq'],
      error: '完整 Item 必须已经应用到本事件序号',
    })
    .refine((event) => event.payload.item.createdSeq > 1, {
      path: ['payload', 'item', 'createdSeq'],
      error: 'Item 创建不能占用 Thread 创建序号',
    })
}

/** 创建时可以直接携带已完成的原子内容，例如用户输入或历史附件。 */
export const ItemCreatedEventSchema = createItemEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED,
).refine((event) => event.payload.item.createdSeq === event.seq, {
  path: ['payload', 'item', 'createdSeq'],
  error: 'Item 创建事件必须使用自身创建序号',
})

/** Item 创建事件类型。 */
export type ItemCreatedEvent = z.infer<typeof ItemCreatedEventSchema>

/** 更新已有展示投影，不提供客户端任意改写历史的命令。 */
export const ItemUpdatedEventSchema = createItemEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_UPDATED,
).refine((event) => event.payload.item.createdSeq < event.seq, {
  path: ['payload', 'item', 'createdSeq'],
  error: 'Item 更新必须发生在创建之后',
})

/** Item 更新事件类型。 */
export type ItemUpdatedEvent = z.infer<typeof ItemUpdatedEventSchema>

/** 已落库的助手文本追加；位置使用 JavaScript UTF-16 字符单元计数。 */
export const ItemTextDeltaEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...executionItemEventShape,
    type: z.literal(HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA),
    payload: z.strictObject({
      /** 同一 Item 上一个已应用事件，不要求与 Thread seq 连续相邻。 */
      previousSeq: threadActivitySeqSchema,
      /** 追加前的 text.length，不是字节数或视觉字符数。 */
      textOffset: z.int().nonnegative(),
      /** 本批已提交的非空增量，不承诺每个模型 token 独立落库。 */
      delta: z.string().min(1),
    }),
  }),
)
  .refine((event) => event.payload.previousSeq < event.seq, {
    path: ['payload', 'previousSeq'],
    error: '文本增量必须接续更早的 Item 事件',
  })
  .refine(
    // 结束位置也按 UTF-16 长度计算，不能在追加后失去整数精度。
    (event) =>
      Number.isSafeInteger(
        event.payload.textOffset + event.payload.delta.length,
      ),
    {
      path: ['payload', 'textOffset'],
      error: '文本增量的结束位置超出安全整数范围',
    },
  )

/** 持久文本增量事件类型。 */
export type ItemTextDeltaEvent = z.infer<typeof ItemTextDeltaEventSchema>

/** 判断展示是否收敛，不把工具成功或远端任务结束混成同一结论。 */
function isSettledItem(payload: ItemPayload): boolean {
  switch (payload.type) {
    case 'assistant_message':
      return payload.status !== 'in_progress'
    case 'tool_call':
      return ['succeeded', 'failed', 'cancelled', 'indeterminate'].includes(
        payload.status,
      )
    case 'approval':
      return payload.status !== 'pending'
    default:
      return true
  }
}

/** 完整内容收敛，失败、部分文本和工具未知结果也须如实保留。 */
export const ItemCompletedEventSchema = createItemEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_COMPLETED,
).refine(
  (event) =>
    event.payload.item.createdSeq < event.seq &&
    isSettledItem(event.payload.item.payload),
  { path: ['payload', 'item'], error: '完成事件必须携带创建后的已收敛 Item' },
)

/** Item 完整内容事件类型。 */
export type ItemCompletedEvent = z.infer<typeof ItemCompletedEventSchema>

/** 发布、过期或撤回原审批，保留实际调用绑定及卡片身份。 */
function createPendingApprovalEventSchema<const TType extends string>(
  type: TType,
) {
  return JsonValueSchema.pipe(
    z.strictObject({
      ...executionItemEventShape,
      type: z.literal(type),
      payload: z.strictObject({ approval: PendingApprovalSchema }),
    }),
  ).refine(
    (event) =>
      event.profileId === event.payload.approval.profileId &&
      event.threadId === event.payload.approval.threadId &&
      event.turnId === event.payload.approval.turnId,
    {
      path: ['payload', 'approval'],
      error: '审批事实与 envelope 的实际执行范围不一致',
    },
  )
}

/** 待决审批已经提交，重连可据此恢复，不代表已经批准。 */
export const ApprovalRequestedEventSchema = createPendingApprovalEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_REQUESTED,
)

/** 待决审批发布事件类型。 */
export type ApprovalRequestedEvent = z.infer<
  typeof ApprovalRequestedEventSchema
>

/** 决定事实序号与提交凭据一致，重试不能另造一个决定事件。 */
export const ApprovalDecidedEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...executionItemEventShape,
    type: z.literal(HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_DECIDED),
    payload: z.strictObject({ result: ApprovalRespondResultSchema }),
  }),
).refine(
  (event) =>
    event.threadId === event.payload.result.threadId &&
    event.turnId === event.payload.result.turnId &&
    event.seq === event.payload.result.decidedSeq,
  {
    path: ['payload', 'result'],
    error: '审批决定的目标或事件序号与凭据不一致',
  },
)

/** 审批决定事件类型。 */
export type ApprovalDecidedEvent = z.infer<typeof ApprovalDecidedEventSchema>

/** 审批有效期结束的事实，不把超时变成默认允许。 */
export const ApprovalExpiredEventSchema = createPendingApprovalEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_EXPIRED,
).refine(
  (event) => Date.parse(event.occurredAt) >= event.payload.approval.expiresAt,
  {
    path: ['occurredAt'],
    error: '审批过期事件不能早于原截止时间',
  },
)

/** 审批过期事件类型。 */
export type ApprovalExpiredEvent = z.infer<typeof ApprovalExpiredEventSchema>

/** 审批被撤回，例如执行已结束或绑定失效，不隐式提交拒绝决定。 */
export const ApprovalCancelledEventSchema = createPendingApprovalEventSchema(
  HARNESS_LIFECYCLE_EVENT_TYPES.APPROVAL_CANCELLED,
)

/** 审批撤回事件类型。 */
export type ApprovalCancelledEvent = z.infer<
  typeof ApprovalCancelledEventSchema
>

/** 本地委派使用父工具 Item，子执行拥有独立 Thread/Turn 和事件序号。 */
const delegationPayloadShape = {
  /** 父工具调用身份，不能用子调用或 RPC id 替代。 */
  invocationId: z.string().min(1),
  /** 已持久化的实际子执行关联。 */
  delegation: DelegationReferenceSchema,
}

/** 持久父子关联已建立，子执行只能在接纳事务提交后开始。 */
export const DelegationCreatedEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...executionItemEventShape,
    type: z.literal(HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_CREATED),
    payload: z.strictObject(delegationPayloadShape),
  }),
).refine(
  (event) =>
    event.payload.delegation.childThreadId !== event.threadId &&
    event.payload.delegation.childTurnId !== event.turnId,
  {
    path: ['payload', 'delegation'],
    error: '父子执行必须使用独立 Thread 和 Turn',
  },
)

/** 本地委派创建事件类型。 */
export type DelegationCreatedEvent = z.infer<
  typeof DelegationCreatedEventSchema
>

/** 子执行结算的父流引用，不复制子 transcript，也不伪造远端状态。 */
export const DelegationSettledEventSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...executionItemEventShape,
    type: z.literal(HARNESS_LIFECYCLE_EVENT_TYPES.DELEGATION_SETTLED),
    payload: z.strictObject({
      ...delegationPayloadShape,
      /** 子 Turn 的真实终态，不能采用模型自行宣告的成功。 */
      status: TurnTerminalStatusSchema,
      /** 子线程先创建、接纳再结算，边界至少为 3，仍不与父流比较。 */
      childThroughSeq: ThreadEventSeqSchema.min(3),
      /** 可向用户展示的结果摘要。 */
      summary: z.string(),
      /** 子执行的错误摘要，不等同父 Turn 的错误。 */
      error: ItemErrorSchema.nullable(),
      /** 部分完成或未知副作用的未决事项，不能默认当成已回滚。 */
      unresolved: z.array(z.string().min(1)),
    }),
  }),
)
  .refine(
    (event) =>
      event.payload.delegation.childThreadId !== event.threadId &&
      event.payload.delegation.childTurnId !== event.turnId,
    {
      path: ['payload', 'delegation'],
      error: '父子结算引用必须保持独立执行身份',
    },
  )
  .refine(
    (event) =>
      event.payload.status === 'failed'
        ? event.payload.error !== null
        : event.payload.status === 'interrupted' ||
          event.payload.error === null,
    { path: ['payload', 'error'], error: '子执行错误摘要必须与其终态对应' },
  )

/** 本地委派结算事件类型。 */
export type DelegationSettledEvent = z.infer<
  typeof DelegationSettledEventSchema
>

/** 首期完整的已知事件集合，不能退回基础 envelope 接受未知事件。 */
export const HarnessLifecycleEventSchema = z.union([
  ThreadCreatedEventSchema,
  TurnCreatedEventSchema,
  TurnStartedEventSchema,
  TurnStatusChangedEventSchema,
  TurnSettledEventSchema,
  ItemCreatedEventSchema,
  ItemUpdatedEventSchema,
  ItemTextDeltaEventSchema,
  ItemCompletedEventSchema,
  ApprovalRequestedEventSchema,
  ApprovalDecidedEventSchema,
  ApprovalExpiredEventSchema,
  ApprovalCancelledEventSchema,
  DelegationCreatedEventSchema,
  DelegationSettledEventSchema,
])

/** 按 type 收窄的已知持久事件联合类型。 */
export type HarnessLifecycleEvent = z.infer<typeof HarnessLifecycleEventSchema>

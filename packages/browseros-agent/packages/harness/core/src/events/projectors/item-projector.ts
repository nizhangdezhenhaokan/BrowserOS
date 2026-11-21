/** 将单条已提交 Item 事实投影为公共展示记录，不执行工具或消费审批。 */
import {
  type ApprovalItemPayload,
  type ItemPayload,
  type ThreadItem,
  ThreadItemSchema,
  type ToolCallItemPayload,
  type UserMessageItemPayload,
} from '@browseros/harness-protocol/app/item'
import {
  HARNESS_LIFECYCLE_EVENT_TYPES,
  HarnessLifecycleEventSchema,
  type ItemCompletedEvent,
  type ItemCreatedEvent,
  type ItemTextDeltaEvent,
  type ItemUpdatedEvent,
} from '@browseros/harness-protocol/events/lifecycle'

/** 接受仓储中的嵌套只读内容，仍由 protocol 完成运行时校验。 */
type ReadonlyData<T> = T extends readonly (infer TItem)[]
  ? readonly ReadonlyData<TItem>[]
  : T extends object
    ? { readonly [TKey in keyof T]: ReadonlyData<T[TKey]> }
    : T

/** 只复用四类既有事实，不建立新的事件或展示载荷。 */
export type ItemProjectionEvent = ReadonlyData<
  ItemCreatedEvent | ItemUpdatedEvent | ItemTextDeltaEvent | ItemCompletedEvent
>

/** Item 创建后不能通过完整快照更换归属、执行或创建身份。 */
const fixedItemFields = [
  'profileId',
  'threadId',
  'turnId',
  'itemId',
  'createdAt',
  'createdSeq',
] as const satisfies readonly (keyof ThreadItem)[]

/** 比较已经过 Schema 解析的扁平绑定；不依赖属性插入顺序。 */
function assertSameBinding(before: object, after: object): void {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const field of fields) {
    if (Reflect.get(before, field) !== Reflect.get(after, field)) {
      throw new Error(`Item 原绑定不能改变：${field}`)
    }
  }
}

/** 公共工具卡片始终绑定原调用，结果未知的后续核对仍可更新展示结果。 */
function assertToolUpdate(
  before: ToolCallItemPayload,
  after: ToolCallItemPayload,
): void {
  for (const field of [
    'invocationId',
    'toolName',
    'argumentsDigest',
    'argumentsSummary',
  ] as const) {
    if (before[field] !== after[field]) {
      throw new Error(`Item 工具绑定不能改变：${field}`)
    }
  }
  // 委派可在调用准备之后建立，一旦建立便不能移除或替换。
  if (before.delegation !== undefined) {
    if (after.delegation === undefined)
      throw new Error('Item 不能移除原委派绑定')
    assertSameBinding(before.delegation, after.delegation)
  }
}

/** 审批展示保留原请求和首次决定，卡片本身不提供有效授权。 */
function assertApprovalUpdate(
  before: ApprovalItemPayload,
  after: ApprovalItemPayload,
): void {
  assertSameBinding(before.request, after.request)
  if (before.status !== 'pending' && after.status !== before.status) {
    throw new Error('已结束审批卡不能重开或更换决定状态')
  }
  if (before.resolution !== null) {
    if (after.resolution === null) throw new Error('Item 不能移除原审批决定')
    assertSameBinding(before.resolution, after.resolution)
  }
}

/** 已接纳的有序用户输入不可借展示更新改写。 */
function assertUserInput(
  before: UserMessageItemPayload,
  after: UserMessageItemPayload,
): void {
  if (
    before.content.length !== after.content.length ||
    before.content.some(
      (entry, index) => entry.text !== after.content[index]?.text,
    )
  ) {
    throw new Error('Item 不能改写原用户输入')
  }
}

/** 核对同一种展示载荷中的稳定来源；领域状态机与派发资格另行验证。 */
function assertPayloadUpdate(before: ItemPayload, after: ItemPayload): void {
  if (before.type !== after.type) {
    throw new Error('Item 载荷种类不能改变')
  }
  if (before.type === 'user_message' && after.type === 'user_message') {
    assertUserInput(before, after)
  }
  if (
    before.type === 'assistant_message' &&
    after.type === 'assistant_message'
  ) {
    if (before.status !== 'in_progress' && after.status !== before.status) {
      throw new Error('已收敛助手 Item 不能重新开始或改写结束状态')
    }
  }
  if (before.type === 'tool_call' && after.type === 'tool_call') {
    assertToolUpdate(before, after)
  }
  if (before.type === 'approval' && after.type === 'approval') {
    assertApprovalUpdate(before, after)
  }
  if (
    before.type === 'context_compaction' &&
    after.type === 'context_compaction'
  ) {
    for (const field of [
      'fromSeq',
      'throughSeq',
      'projectorVersion',
    ] as const) {
      if (before[field] !== after[field])
        throw new Error('Item 压缩来源不能改变')
    }
  }
  if (
    before.type === 'expert_task_reference' &&
    after.type === 'expert_task_reference'
  ) {
    for (const field of [
      'remoteTaskBindingId',
      'expertId',
      'expertRevision',
    ] as const) {
      if (before[field] !== after[field])
        throw new Error('Item 专家绑定不能改变')
    }
  }
  if (
    before.type === 'artifact_reference' &&
    after.type === 'artifact_reference'
  ) {
    if (before.artifactId !== after.artifactId)
      throw new Error('Item 附件绑定不能改变')
  }
}

/** 增量必须精确接续仍在生成的助手文本，不做补齐、去重或自动修复。 */
function appendText(
  previous: ThreadItem,
  fact: ItemTextDeltaEvent,
): ThreadItem {
  const payload = previous.payload
  if (
    payload.type !== 'assistant_message' ||
    payload.status !== 'in_progress'
  ) {
    throw new Error('文本增量只适用于仍在生成的助手 Item')
  }
  if (fact.payload.previousSeq !== previous.lastSeq) {
    throw new Error('文本增量未接续 Item 上一事实')
  }
  if (fact.payload.textOffset !== payload.text.length) {
    throw new Error('文本增量位置必须等于当前 UTF-16 长度')
  }
  // Schema 已检查 offset + delta.length；此处同时核对实际文本的结束位置。
  if (!Number.isSafeInteger(payload.text.length + fact.payload.delta.length)) {
    throw new Error('文本增量结束位置超出安全整数范围')
  }
  const activityAt = Date.parse(fact.occurredAt)
  if (!Number.isSafeInteger(activityAt))
    throw new Error('Item 活动时间必须是安全整数毫秒')
  return ThreadItemSchema.parse({
    ...previous,
    lastSeq: fact.seq,
    // 增量没有完整更新时间，使用已知最大值；事件先后只由 seq 判断。
    updatedAt: Math.max(previous.updatedAt, activityAt),
    payload: { ...payload, text: payload.text + fact.payload.delta },
  })
}

/**
 * 应用目标 Item 的一条事实并返回独立副本，current=null 只接受创建。
 * 调用 owner 负责可信范围、完整 Thread 连续性、事件去重与同事务提交。
 */
export function projectItemEvent(
  current: ReadonlyData<ThreadItem> | null,
  event: ItemProjectionEvent,
): ThreadItem {
  // 先解析再读取判别字段，避免 getter、非法原型或未来格式绕过校验。
  const fact = HarnessLifecycleEventSchema.parse(event)
  if (
    fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED &&
    fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_UPDATED &&
    fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA &&
    fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_COMPLETED
  ) {
    throw new Error('Item 投影器只接受四类 Item 事实')
  }
  const previous = current === null ? null : ThreadItemSchema.parse(current)
  if (previous === null) {
    if (fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED) {
      throw new Error('缺少 Item 创建事实')
    }
    return ThreadItemSchema.parse(fact.payload.item)
  }
  if (fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED) {
    throw new Error('已有 Item 不能重复创建')
  }
  if (
    fact.profileId !== previous.profileId ||
    fact.threadId !== previous.threadId ||
    fact.itemId !== previous.itemId ||
    (fact.turnId ?? null) !== previous.turnId
  ) {
    throw new Error('Item 事实与当前记录范围不一致')
  }
  if (previous.createdSeq < 2 || fact.seq <= previous.lastSeq) {
    throw new Error('Item 事实必须晚于合法的已有记录')
  }
  if (fact.type === HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA) {
    return appendText(previous, fact)
  }
  const next = fact.payload.item
  for (const field of fixedItemFields) {
    if (previous[field] !== next[field]) {
      throw new Error(`Item 固定字段不能改变：${field}`)
    }
  }
  assertPayloadUpdate(previous.payload, next.payload)
  // 完整事实替换展示文本，不能将最终文本再次拼到已应用的增量之后。
  return ThreadItemSchema.parse(next)
}

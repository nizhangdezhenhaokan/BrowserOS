import { z } from 'zod'
import { JsonValueSchema } from '../rpc/schema'
import { ApprovalRespondResultSchema, PendingApprovalSchema } from './approval'
import { TurnErrorSchema, TurnInputSchema } from './turn'

/** 助手文本的展示状态；整轮执行的具体终态仍以 Turn 为准。 */
export const AssistantMessageStatusSchema = z.enum([
  'in_progress',
  'completed',
  'interrupted',
])

/** 助手消息状态类型。 */
export type AssistantMessageStatus = z.infer<
  typeof AssistantMessageStatusSchema
>

/** 调用事实状态，结果未知不能写成成功、失败或已回滚。 */
export const ToolInvocationStatusSchema = z.enum([
  'prepared',
  'authorized',
  'dispatched',
  'succeeded',
  'failed',
  'cancelled',
  'indeterminate',
])

/** 工具调用状态类型，与 Turn 状态分开。 */
export type ToolInvocationStatus = z.infer<typeof ToolInvocationStatusSchema>

/** 审批卡片的记录状态，不表示批准当前仍有效。 */
export const ApprovalItemStatusSchema = z.enum([
  'pending',
  'decided',
  'expired',
  'cancelled',
])

/** 审批展示状态类型。 */
export type ApprovalItemStatus = z.infer<typeof ApprovalItemStatusSchema>

/** 复用 code/message 错误摘要格式，工具失败不直接等同整轮失败。 */
export const ItemErrorSchema = TurnErrorSchema

/** Item 的脱敏错误摘要。 */
export type ItemError = z.infer<typeof ItemErrorSchema>

/** 本地委派导航引用，完整预算、授权和实例关系由服务端记录管理。 */
export const DelegationReferenceSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 持久委派身份。 */
    delegationId: z.string().min(1),
    /** 服务端解析出的目标 Agent。 */
    targetAgentId: z.string().min(1),
    /** 子线程的独立事件流身份。 */
    childThreadId: z.string().min(1),
    /** 实际子执行身份，不复用父 Turn。 */
    childTurnId: z.string().min(1),
  }),
)

/** 本地委派引用类型。 */
export type DelegationReference = z.infer<typeof DelegationReferenceSchema>

/** 用户输入的持久展示载荷，复用首期有序文本输入。 */
export const UserMessageItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 用户消息判别字段。 */
    type: z.literal('user_message'),
    /** 已接纳输入，Item 身份由服务端分配。 */
    content: TurnInputSchema,
  }),
)

/** 用户消息载荷类型。 */
export type UserMessageItemPayload = z.infer<
  typeof UserMessageItemPayloadSchema
>

/** 用户可见的助手文本，不包含模型内部推理或原始请求。 */
export const AssistantMessageItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 助手消息判别字段。 */
    type: z.literal('assistant_message'),
    /** 流式开始时允许为空，完成后由完整 Item 收敛最终文本。 */
    text: z.string(),
    /** 本条文本是否已正常完成。 */
    status: AssistantMessageStatusSchema,
  }),
)

/** 助手消息载荷类型。 */
export type AssistantMessageItemPayload = z.infer<
  typeof AssistantMessageItemPayloadSchema
>

/** 工具调用与结果使用同一 invocationId，并更新同一个展示 Item。 */
export const ToolCallItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 工具调用判别字段。 */
    type: z.literal('tool_call'),
    /** 持久调用身份，不是可再次执行的命令。 */
    invocationId: z.string().min(1),
    /** 工具名称，具体注册与派发由 Executor 管理。 */
    toolName: z.string().min(1),
    /** 服务端规范化参数的绑定摘要。 */
    argumentsDigest: z.string().min(1),
    /** 可对用户展示的脱敏参数摘要，不是执行参数。 */
    argumentsSummary: z.string(),
    /** 工具调用的已提交事实状态。 */
    status: ToolInvocationStatusSchema,
    /** 可读结果摘要；尚无结果时为 null，不承诺包含完整工具输出。 */
    resultSummary: z.string().nullable(),
    /** 失败或结果未知时必须提供错误摘要，其余状态为 null。 */
    error: ItemErrorSchema.nullable(),
    /** 结果关联的 artifact 身份，下载和访问另行授权。 */
    artifactIds: z.array(z.string().min(1)),
    /** 本地委派可展开到子线程，不把子 transcript 复制到父 Item。 */
    delegation: DelegationReferenceSchema.exactOptional(),
  }),
)
  .refine(
    (call) =>
      call.status === 'failed' || call.status === 'indeterminate'
        ? call.error !== null
        : call.error === null,
    {
      path: ['error'],
      error: '失败或未知结果必须有错误摘要，其余状态不能有错误',
    },
  )
  .refine(
    (call) => call.status !== 'succeeded' || call.resultSummary !== null,
    {
      path: ['resultSummary'],
      error: '成功调用必须有结果摘要，允许为空字符串',
    },
  )
  .refine(
    (call) =>
      !['prepared', 'authorized', 'dispatched'].includes(call.status) ||
      (call.resultSummary === null && call.artifactIds.length === 0),
    {
      path: ['resultSummary'],
      error: '尚未结算的调用不能包含结果摘要或结果附件',
    },
  )

/** 工具调用载荷类型。 */
export type ToolCallItemPayload = z.infer<typeof ToolCallItemPayloadSchema>

/** 审批卡保留原请求与历史提交凭据，实际授权状态仍由审批服务判断。 */
export const ApprovalItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 审批展示判别字段。 */
    type: z.literal('approval'),
    /** 本条卡片记录状态，不能作为有效 grant。 */
    status: ApprovalItemStatusSchema,
    /** 原始已持久化待决数据，决定后仍保留其绑定。 */
    request: PendingApprovalSchema,
    /** decided 时保留提交凭据，其余状态显式为 null。 */
    resolution: ApprovalRespondResultSchema.nullable(),
  }),
)
  .refine(
    (approval) =>
      (approval.status === 'decided') === (approval.resolution !== null),
    { path: ['resolution'], error: '只有已决定的审批卡必须携带提交凭据' },
  )
  .superRefine((approval, context) => {
    const resolution = approval.resolution
    if (resolution === null) return
    // 历史凭据必须属于原请求，不能把其他调用的批准展示在此卡片上。
    for (const field of [
      'approvalId',
      'threadId',
      'turnId',
      'invocationId',
    ] as const) {
      if (resolution[field] !== approval.request[field]) {
        context.addIssue({
          code: 'custom',
          path: ['resolution', field],
          message: '审批凭据与原请求的目标不一致',
        })
      }
    }
    if (
      resolution.decidedAt < approval.request.requestedAt ||
      resolution.decidedAt >= approval.request.expiresAt
    ) {
      context.addIssue({
        code: 'custom',
        path: ['resolution', 'decidedAt'],
        message: '原决定时间必须位于审批有效区间内',
      })
    }
  })

/** 审批展示载荷类型。 */
export type ApprovalItemPayload = z.infer<typeof ApprovalItemPayloadSchema>

/** 上下文压缩的公开记录，不把内部模型摘要全文作为 UI transcript。 */
export const ContextCompactionItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 压缩记录判别字段。 */
    type: z.literal('context_compaction'),
    /** 覆盖的首个 Thread 事件序号，包含端点。 */
    fromSeq: z.int().positive(),
    /** 覆盖的最后 Thread 事件序号，包含端点。 */
    throughSeq: z.int().positive(),
    /** 生成该压缩记录的投影版本，版本支持另由服务端检查。 */
    projectorVersion: z.int().positive(),
    /** 可向用户展示的压缩说明，不代替内部模型上下文。 */
    summary: z.string(),
  }),
).refine((compaction) => compaction.throughSeq >= compaction.fromSeq, {
  path: ['throughSeq'],
  error: '压缩覆盖的结束序号不能早于开始序号',
})

/** 压缩说明载荷类型。 */
export type ContextCompactionItemPayload = z.infer<
  typeof ContextCompactionItemPayloadSchema
>

/** 远端专家任务的本地绑定引用，不复制其独立生命周期或凭据。 */
export const ExpertTaskReferenceItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 专家任务引用判别字段。 */
    type: z.literal('expert_task_reference'),
    /** 服务端持久 RemoteTaskBinding 身份，不能据此跨会话查询。 */
    remoteTaskBindingId: z.string().min(1),
    /** 本地注册的专家身份。 */
    expertId: z.string().min(1),
    /** 本次绑定的专家目录版本。 */
    expertRevision: z.string().min(1),
    /** 用户可见的任务标签。 */
    label: z.string().min(1),
  }),
)

/** 专家任务引用载荷类型。 */
export type ExpertTaskReferenceItemPayload = z.infer<
  typeof ExpertTaskReferenceItemPayloadSchema
>

/** artifact 的展示引用，完整可用性与访问契约由后续 artifact 协议定义。 */
export const ArtifactReferenceItemPayloadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** artifact 引用判别字段。 */
    type: z.literal('artifact_reference'),
    /** 受授权管理的 artifact 身份，不是本地文件路径或下载 URL。 */
    artifactId: z.string().min(1),
    /** 用户可见的附件标签。 */
    label: z.string().min(1),
  }),
)

/** artifact 引用载荷类型。 */
export type ArtifactReferenceItemPayload = z.infer<
  typeof ArtifactReferenceItemPayloadSchema
>

/** 七类明确载荷；未知类型不能以任意 JSON 静默混入历史或事件。 */
export const ItemPayloadSchema = z.union([
  UserMessageItemPayloadSchema,
  AssistantMessageItemPayloadSchema,
  ToolCallItemPayloadSchema,
  ApprovalItemPayloadSchema,
  ContextCompactionItemPayloadSchema,
  ExpertTaskReferenceItemPayloadSchema,
  ArtifactReferenceItemPayloadSchema,
])

/** 通过 type 收窄的 Item 载荷联合类型。 */
export type ItemPayload = z.infer<typeof ItemPayloadSchema>

/** 可由事件重建的公共展示投影；Item 本身不是 RPC 或执行命令。 */
export const ThreadItemSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 服务端确认的 Profile 归属。 */
    profileId: z.string().min(1),
    /** 所属持久线程。 */
    threadId: z.string().min(1),
    /** 所属执行；导入消息或线程级附件尚无执行关联时显式为 null。 */
    turnId: z.string().min(1).nullable(),
    /** 持久展示单元身份，由服务端分配。 */
    itemId: z.string().min(1),
    /** 创建时间，使用 Unix 毫秒安全整数。 */
    createdAt: z.int().nonnegative(),
    /** 最后更新时间，不能早于创建时间。 */
    updatedAt: z.int().nonnegative(),
    /** 创建该 Item 的 Thread 事件序号。 */
    createdSeq: z.int().positive(),
    /** 此投影最后应用的 Thread 事件序号，不是分页游标。 */
    lastSeq: z.int().positive(),
    /** 具体展示内容与关联。 */
    payload: ItemPayloadSchema,
  }),
)
  .refine((item) => item.updatedAt >= item.createdAt, {
    path: ['updatedAt'],
    error: 'Item 更新时间不能早于创建时间',
  })
  .refine((item) => item.lastSeq >= item.createdSeq, {
    path: ['lastSeq'],
    error: 'Item 最后应用序号不能早于创建序号',
  })
  .superRefine((item, context) => {
    const payload = item.payload
    // 真实执行记录必须关联 Turn，旧消息和线程级附件可以没有该关联。
    if (
      item.turnId === null &&
      !['user_message', 'assistant_message', 'artifact_reference'].includes(
        payload.type,
      )
    ) {
      context.addIssue({
        code: 'custom',
        path: ['turnId'],
        message: '执行类 Item 必须关联 Turn',
      })
    }
    if (payload.type === 'tool_call' && payload.delegation) {
      if (
        payload.delegation.childThreadId === item.threadId ||
        payload.delegation.childTurnId === item.turnId
      ) {
        context.addIssue({
          code: 'custom',
          path: ['payload', 'delegation'],
          message: '父子执行必须使用独立 Thread 和 Turn',
        })
      }
    }
    if (
      payload.type === 'context_compaction' &&
      payload.throughSeq >= item.createdSeq
    ) {
      context.addIssue({
        code: 'custom',
        path: ['payload', 'throughSeq'],
        message: '压缩只能覆盖本条记录创建前的事件',
      })
    }
    if (payload.type !== 'approval') return
    // 审批的原请求和决定都必须属于当前 Item 的实际执行范围。
    for (const field of ['profileId', 'threadId', 'turnId'] as const) {
      if (payload.request[field] !== item[field]) {
        context.addIssue({
          code: 'custom',
          path: ['payload', 'request', field],
          message: '审批请求与 Item 的执行范围不一致',
        })
      }
    }
    if (payload.resolution !== null) {
      // 决定只能发生在原待决卡片创建之后，不能倒置同一 Thread 的事实顺序。
      if (payload.resolution.decidedSeq <= item.createdSeq) {
        context.addIssue({
          code: 'custom',
          path: ['payload', 'resolution', 'decidedSeq'],
          message: '审批决定序号必须晚于卡片创建序号',
        })
      }
      if (payload.resolution.decidedSeq > item.lastSeq) {
        context.addIssue({
          code: 'custom',
          path: ['lastSeq'],
          message: 'Item 尚未应用到该审批决定的事件序号',
        })
      }
      if (payload.resolution.decidedAt > item.updatedAt) {
        context.addIssue({
          code: 'custom',
          path: ['updatedAt'],
          message: 'Item 更新时间不能早于审批决定时间',
        })
      }
    }
  })

/** 公共 Thread Item 类型，由 Schema 单向推导。 */
export type ThreadItem = z.infer<typeof ThreadItemSchema>

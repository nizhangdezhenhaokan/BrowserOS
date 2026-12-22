import { z } from 'zod'
import type { JsonRpcRequest, JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { DriverKindSchema } from './capabilities'
import {
  createPaginationResultSchema,
  PaginationCursorSchema,
  PaginationLimitSchema,
} from './common'

/** 专家管理使用根线程以独立结算工具任务，不属于用户的顶层会话。 */
export const EXPERT_TASK_READ_AGENT = 'native-expert-task-read'
export const EXPERT_TASK_CONTROL_AGENT = 'native-expert-task-control'

/** 后台专用根由 Jobs 与 Workflow 分别授权。通用历史不能绕过任务授权。 */
export const BACKGROUND_AGENT = 'native-background-text'
export const WORKFLOW_TOOL_AGENT = 'native-workflow-text-statistics'

export function isDirectoryThread(thread: Thread) {
  return (
    thread.origin.type === 'root' &&
    thread.agentDefinitionId !== EXPERT_TASK_READ_AGENT &&
    thread.agentDefinitionId !== EXPERT_TASK_CONTROL_AGENT &&
    thread.agentDefinitionId !== BACKGROUND_AGENT &&
    thread.agentDefinitionId !== WORKFLOW_TOOL_AGENT
  )
}

/** 创建持久线程的方法名。 */
export const THREAD_CREATE_METHOD = 'thread/create' as const

/** 读取线程快照的方法名。 */
export const THREAD_READ_METHOD = 'thread/read' as const

/** 分页查询线程的方法名。 */
export const THREAD_LIST_METHOD = 'thread/list' as const

/** 恢复可读线程及其资源的方法名，不自动继续旧 Turn。 */
export const THREAD_RESUME_METHOD = 'thread/resume' as const

/** 线程来源摘要；委派关联由服务端生成，不作为客户端授权依据。 */
export const ThreadOriginSchema = JsonValueSchema.pipe(
  z.discriminatedUnion('type', [
    z.strictObject({
      /** 顶层会话，没有父线程。 */
      type: z.literal('root'),
    }),
    z.strictObject({
      /** 内部委派会话，默认不出现在顶层列表。 */
      type: z.literal('delegation'),
      /** 对应的持久委派记录，完整父子执行关系由该记录维护。 */
      delegationId: z.string().min(1),
      /** 直接父线程，用于授权后的会话导航。 */
      parentThreadId: z.string().min(1),
    }),
  ]),
)

/** 线程来源类型，由 Schema 单向推导。 */
export type ThreadOrigin = z.infer<typeof ThreadOriginSchema>

/** 线程公共元数据，不包含完整历史、凭据或驱动进程句柄。 */
export const ThreadSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 持久线程标识，不限定 UUID 格式，便于保留导入的会话 ID。 */
    threadId: z.string().min(1),
    /** 服务端确认的 Profile 归属，不能由请求参数切换。 */
    profileId: z.string().min(1),
    /** 当前绑定的 Agent 定义；具体配置由服务端解析。 */
    agentDefinitionId: z.string().min(1),
    /** 服务端解析出的驱动种类，不代表驱动当前一定可用。 */
    driver: DriverKindSchema,
    /** 展示标题，空字符串表示尚无标题。 */
    title: z.string(),
    /** 是否归档，与 Turn 的执行状态分开。 */
    archived: z.boolean(),
    /** 顶层或内部委派来源。 */
    origin: ThreadOriginSchema,
    /** 创建时间，使用 Unix 毫秒安全整数。 */
    createdAt: z.int().nonnegative(),
    /** 元数据或会话活动的最后更新时间，使用 Unix 毫秒。 */
    updatedAt: z.int().nonnegative(),
  }),
)
  .refine((thread) => thread.updatedAt >= thread.createdAt, {
    path: ['updatedAt'],
    error: '更新时间不能早于创建时间',
  })
  .refine(
    (thread) =>
      thread.origin.type !== 'delegation' ||
      thread.origin.parentThreadId !== thread.threadId,
    { path: ['origin', 'parentThreadId'], error: '线程不能委派给自身' },
  )

/** 线程元数据类型，由 Schema 单向推导。 */
export type Thread = z.infer<typeof ThreadSchema>

/** 同一读取边界下的线程快照，历史正文另由 history/read 查询。 */
export const ThreadSnapshotSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 授权范围内的线程元数据。 */
    thread: ThreadSchema,
    /** 当前非终态 Turn，包括取消中；没有时显式返回 null。 */
    activeTurnId: z.string().min(1).nullable(),
    /** 此快照已应用的线程事件序号；尚无事件时为 0。 */
    throughSeq: z.int().nonnegative(),
  }),
).refine(
  // 活跃执行已有接纳事实，不能出现在尚无事件的快照中。
  (snapshot) => snapshot.activeTurnId === null || snapshot.throughSeq > 0,
  { path: ['activeTurnId'], error: '零事件快照不能包含活跃执行' },
)

/** 线程快照类型，由 Schema 单向推导。 */
export type ThreadSnapshot = z.infer<typeof ThreadSnapshotSchema>

/** 创建顶层线程的参数；省略的配置由服务端默认策略解析。 */
export const ThreadCreateParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 可选展示标题，允许先创建无标题线程。 */
    title: z.string().exactOptional(),
    /** 请求使用的 Agent 定义，服务端仍须检查可用性与权限。 */
    agentDefinitionId: z.string().min(1).exactOptional(),
  }),
)

/** thread/create 的参数，不允许客户端指定 Profile 或委派父子关系。 */
export type ThreadCreateParams = z.infer<typeof ThreadCreateParamsSchema>

/** 公共创建方法只返回顶层线程，内部委派由独立服务创建。 */
export const ThreadCreateResultSchema = ThreadSnapshotSchema.refine(
  (snapshot) => snapshot.thread.origin.type === 'root',
  { path: ['thread', 'origin'], error: '公共创建方法不能返回内部委派线程' },
)

/** thread/create 的成功结果。 */
export type ThreadCreateResult = z.infer<typeof ThreadCreateResultSchema>

/** 创建请求必须携带参数对象，使用默认配置时传入空对象。 */
export type ThreadCreateRequest = Omit<
  JsonRpcRequest<ThreadCreateParams>,
  'method' | 'params'
> & {
  /** 固定创建方法名。 */
  method: typeof THREAD_CREATE_METHOD
  /** 必填创建参数。 */
  params: ThreadCreateParams
}

/** 创建线程的完整成功响应。 */
export type ThreadCreateSuccessResponse =
  JsonRpcSuccessResponse<ThreadCreateResult>

/** 校验完整创建请求，拒绝通知及额外身份、权限字段。 */
export const ThreadCreateRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_CREATE_METHOD),
    params: ThreadCreateParamsSchema,
  }),
) satisfies z.ZodType<ThreadCreateRequest>

/** 校验完整创建成功响应，复用公共线程快照。 */
export const ThreadCreateSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadCreateResultSchema,
  }),
) satisfies z.ZodType<ThreadCreateSuccessResponse>

/** 读取指定线程；授权范围来自已认证连接。 */
export const ThreadReadParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 要读取的持久线程标识。 */
    threadId: z.string().min(1),
  }),
)

/** thread/read 的参数。 */
export type ThreadReadParams = z.infer<typeof ThreadReadParamsSchema>

/** 只读线程快照，不加载全部 Turn/Item 历史。 */
export const ThreadReadResultSchema = ThreadSnapshotSchema

/** thread/read 的成功结果。 */
export type ThreadReadResult = z.infer<typeof ThreadReadResultSchema>

/** 读取请求必须携带目标线程和请求 ID。 */
export type ThreadReadRequest = Omit<
  JsonRpcRequest<ThreadReadParams>,
  'method' | 'params'
> & {
  /** 固定读取方法名。 */
  method: typeof THREAD_READ_METHOD
  /** 必填读取参数。 */
  params: ThreadReadParams
}

/** 读取线程的完整成功响应。 */
export type ThreadReadSuccessResponse = JsonRpcSuccessResponse<ThreadReadResult>

/** 校验完整读取请求。 */
export const ThreadReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_READ_METHOD),
    params: ThreadReadParamsSchema,
  }),
) satisfies z.ZodType<ThreadReadRequest>

/** 校验完整读取成功响应。 */
export const ThreadReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadReadResultSchema,
  }),
) satisfies z.ZodType<ThreadReadSuccessResponse>

/** 线程列表参数，服务端先限定授权范围，再筛选和分页。 */
export const ThreadListParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 可选页大小，默认值及业务上限由服务端配置决定。 */
    limit: PaginationLimitSchema.exactOptional(),
    /** 不透明分页游标，不作为事件 afterSeq 使用。 */
    cursor: PaginationCursorSchema.exactOptional(),
    /** 可选标题或历史文本查询，不改变 Profile 授权范围。 */
    query: z.string().min(1).exactOptional(),
    /** 省略或 false 时查询未归档线程，true 时仅查询已归档线程。 */
    archived: z.boolean().exactOptional(),
    /** 省略或 false 时排除内部委派线程；true 仍需服务端授权。 */
    includeInternal: z.boolean().exactOptional(),
  }),
)

/** 目录范围由签名连接和 Host 决定，不允许传入身份、检索词、游标或内部线程开关。 */
export const THREAD_LIST_WATCH_METHOD = 'thread/list/watch' as const
export const THREAD_LIST_CHANGED = 'thread/list/changed' as const

export const ThreadListWatchParamsSchema = JsonValueSchema.pipe(
  z.strictObject({}),
)
export type ThreadListWatchParams = z.infer<typeof ThreadListWatchParamsSchema>
export const ThreadListWatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_LIST_WATCH_METHOD),
    params: ThreadListWatchParamsSchema,
  }),
)
const watching = z.strictObject({ status: z.literal('watching') })
export type ThreadListWatchResult = z.infer<typeof watching>
export const ThreadListWatchSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: watching,
  }),
)

/** 只提示重新核对目录或撤下视图，行、顺序及活动状态由 list 和 read 返回。 */
const directoryChange = z.strictObject({
  status: z.enum(['changed', 'unavailable']),
})
export type ThreadListChanged = z.infer<typeof directoryChange>
export const ThreadListChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(THREAD_LIST_CHANGED),
    params: directoryChange,
  }),
)

/** thread/list 的分页和筛选参数。 */
export type ThreadListParams = z.infer<typeof ThreadListParamsSchema>

/** 列表只返回同一 Profile 的唯一线程；快照另由 thread/read 获取。 */
export const ThreadListResultSchema = createPaginationResultSchema(
  ThreadSchema,
).superRefine((page, context) => {
  const profileId = page.items[0]?.profileId
  const threadIds = new Set<string>()
  for (const [index, thread] of page.items.entries()) {
    // 页内归属一致不代表已经获得该 Profile 的访问权限。
    if (thread.profileId !== profileId) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'profileId'],
        message: '同一线程列表不能混合多个 Profile',
      })
    }
    if (threadIds.has(thread.threadId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'threadId'],
        message: '同一列表页不能重复使用 threadId',
      })
    }
    threadIds.add(thread.threadId)
  }
})

/** thread/list 的成功结果，末页 nextCursor 必须为 null。 */
export type ThreadListResult = z.infer<typeof ThreadListResultSchema>

/** 列表请求必须携带参数对象，默认查询传入空对象。 */
export type ThreadListRequest = Omit<
  JsonRpcRequest<ThreadListParams>,
  'method' | 'params'
> & {
  /** 固定列表方法名。 */
  method: typeof THREAD_LIST_METHOD
  /** 必填分页与筛选参数。 */
  params: ThreadListParams
}

/** 查询线程列表的完整成功响应。 */
export type ThreadListSuccessResponse = JsonRpcSuccessResponse<ThreadListResult>

/** 校验完整列表请求，默认策略留给服务端而不自动填值。 */
export const ThreadListRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_LIST_METHOD),
    params: ThreadListParamsSchema,
  }),
) satisfies z.ZodType<ThreadListRequest>

/** 校验完整列表成功响应和每个线程的元数据。 */
export const ThreadListSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadListResultSchema,
  }),
) satisfies z.ZodType<ThreadListSuccessResponse>

/** 恢复指定线程的可读会话与资源，不接收旧输入或驱动覆盖。 */
export const ThreadResumeParamsSchema = ThreadReadParamsSchema

/** thread/resume 的参数，与 thread/read 使用相同目标字段。 */
export type ThreadResumeParams = z.infer<typeof ThreadResumeParamsSchema>

/** 恢复后的线程快照，不代表旧 Turn 已继续或副作用被重做。 */
export const ThreadResumeResultSchema = ThreadSnapshotSchema

/** thread/resume 的成功结果。 */
export type ThreadResumeResult = z.infer<typeof ThreadResumeResultSchema>

/** 恢复线程请求，会话恢复与授权检查由服务端负责。 */
export type ThreadResumeRequest = Omit<
  JsonRpcRequest<ThreadResumeParams>,
  'method' | 'params'
> & {
  /** 固定恢复方法名。 */
  method: typeof THREAD_RESUME_METHOD
  /** 必填恢复参数。 */
  params: ThreadResumeParams
}

/** 恢复线程的完整成功响应。 */
export type ThreadResumeSuccessResponse =
  JsonRpcSuccessResponse<ThreadResumeResult>

/** 校验完整恢复请求，拒绝通过历史、文件路径或参数覆盖重放执行。 */
export const ThreadResumeRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_RESUME_METHOD),
    params: ThreadResumeParamsSchema,
  }),
) satisfies z.ZodType<ThreadResumeRequest>

/** 校验完整恢复成功响应；本方法不隐式建立事件订阅。 */
export const ThreadResumeSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadResumeResultSchema,
  }),
) satisfies z.ZodType<ThreadResumeSuccessResponse>

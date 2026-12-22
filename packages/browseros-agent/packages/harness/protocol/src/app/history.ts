import { z } from 'zod'
import {
  ThreadEventCursorSchema,
  ThreadEventSeqSchema,
} from '../events/envelope'
import type { JsonRpcRequest, JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { PaginationCursorSchema, PaginationLimitSchema } from './common'
import { ThreadItemSchema } from './item'

/** 分页读取 Thread 公共展示历史的方法名。 */
export const HISTORY_READ_METHOD = 'history/read' as const

/** 首次捕获快照，后续 cursor 继续读取同一份历史。 */
export const HistoryReadParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 目标线程，Profile 与主体由已认证连接确定。 */
    threadId: z.string().min(1),
    /** 可选页大小，默认值与实际上限由服务端决定。 */
    limit: PaginationLimitSchema.exactOptional(),
    /** 不透明续页游标，绑定授权范围、快照和排序位置。 */
    cursor: PaginationCursorSchema.exactOptional(),
    /** 可选快照边界；有 cursor 时必须与其绑定边界一致。 */
    throughSeq: ThreadEventCursorSchema.exactOptional(),
  }),
)

/** history/read 的参数，不允许覆盖宿主身份或执行历史。 */
export type HistoryReadParams = z.infer<typeof HistoryReadParamsSchema>

/** 固定 Thread 边界上的 Item 投影页，按创建序号升序排列。 */
export const HistoryReadResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 服务端确认的可读 Profile。 */
    profileId: z.string().min(1),
    /** 此页唯一所属线程。 */
    threadId: z.string().min(1),
    /** 本轮历史投影已完整应用的 Thread 边界，不是末 Item 序号。 */
    throughSeq: ThreadEventCursorSchema,
    /** 公共展示投影，不包含模型请求、原始工具输出或私有状态。 */
    items: z.array(ThreadItemSchema),
    /** 后续页使用不透明游标；末页显式返回 null。 */
    nextCursor: PaginationCursorSchema.nullable(),
  }),
).superRefine((page, context) => {
  let previousCreatedSeq = 0
  const itemIds = new Set<string>()
  for (const [index, item] of page.items.entries()) {
    // 每页只包含当前授权范围，不能混入其他 Thread 的投影。
    for (const field of ['profileId', 'threadId'] as const) {
      if (item[field] !== page[field]) {
        context.addIssue({
          code: 'custom',
          path: ['items', index, field],
          message: '历史 Item 不属于本页的 Profile/Thread',
        })
      }
    }
    if (item.createdSeq <= previousCreatedSeq) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'createdSeq'],
        message: '历史 Item 必须按创建序号严格递增',
      })
    }
    if (item.lastSeq > page.throughSeq) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'lastSeq'],
        message: '历史 Item 不能包含快照边界之后的更新',
      })
    }
    if (itemIds.has(item.itemId)) {
      context.addIssue({
        code: 'custom',
        path: ['items', index, 'itemId'],
        message: '同一历史页不能重复使用 itemId',
      })
    }
    previousCreatedSeq = item.createdSeq
    itemIds.add(item.itemId)
  }
  // 有续页时必须取得进展，空的完成页仍然可以成立。
  if (page.nextCursor !== null && page.items.length === 0) {
    context.addIssue({
      code: 'custom',
      path: ['nextCursor'],
      message: '空历史页不能声明后续游标',
    })
  }
})

/** history/read 的成功结果，快照完整性由历史服务保证。 */
export type HistoryReadResult = z.infer<typeof HistoryReadResultSchema>

/** 独立历史查询请求，必须显式提供参数。 */
export type HistoryReadRequest = Omit<
  JsonRpcRequest<HistoryReadParams>,
  'method' | 'params'
> & {
  /** 固定历史读取方法名。 */
  method: typeof HISTORY_READ_METHOD
  /** 必填目标线程与可选分页边界。 */
  params: HistoryReadParams
}

/** 历史页的完整成功响应。 */
export type HistoryReadSuccessResponse =
  JsonRpcSuccessResponse<HistoryReadResult>

/** 校验完整历史请求，游标真实性和授权由后续服务检查。 */
export const HistoryReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(HISTORY_READ_METHOD),
    params: HistoryReadParamsSchema,
  }),
) satisfies z.ZodType<HistoryReadRequest>

/** 校验完整历史成功响应，不把失败响应当成空历史。 */
export const HistoryReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: HistoryReadResultSchema,
  }),
) satisfies z.ZodType<HistoryReadSuccessResponse>

/** 一个已验签连接只观察一个原根会话。交接期间的变化由调用方重新读取快照。 */
export const HISTORY_WATCH_METHOD = 'history/watch' as const
export const HISTORY_CHANGED = 'history/changed' as const
export const HistoryWatchParamsSchema = JsonValueSchema.pipe(
  HistoryReadParamsSchema.out.pick({ threadId: true }).extend({
    throughSeq: ThreadEventSeqSchema,
  }),
)
export type HistoryWatchParams = z.infer<typeof HistoryWatchParamsSchema>
export const HistoryWatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(HISTORY_WATCH_METHOD),
    params: HistoryWatchParamsSchema,
  }),
)
const watching = z.strictObject({ status: z.literal('watching') })
export type HistoryWatchResult = z.infer<typeof watching>
export const HistoryWatchSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: watching,
  }),
)

/** 只提示核对或撤下原视图，不交付身份、水位、正文、事件或权限。 */
const changed = z.strictObject({ status: z.enum(['changed', 'unavailable']) })
export type HistoryChanged = z.infer<typeof changed>
export const HistoryChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(HISTORY_CHANGED),
    params: changed,
  }),
)

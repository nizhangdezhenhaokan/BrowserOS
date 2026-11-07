import { z } from 'zod'
import { ThreadEventCursorSchema } from '../events/envelope'
import { HarnessLifecycleEventSchema } from '../events/lifecycle'
import type {
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcSuccessResponse,
} from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { PaginationLimitSchema } from './common'

/** 从 Thread 持久游标读取已知事实的方法名。 */
export const EVENTS_READ_METHOD = 'events/read' as const

/** 建立当前连接的线程订阅，不隐式启动或恢复执行。 */
export const THREAD_SUBSCRIBE_METHOD = 'thread/subscribe' as const

/** 释放当前连接中指定订阅的方法名。 */
export const THREAD_UNSUBSCRIBE_METHOD = 'thread/unsubscribe' as const

/** 服务端发送 Thread 持久事实的通知名。 */
export const THREAD_EVENT_METHOD = 'thread/event' as const

/** 事件读取使用数字边界，不复用列表分页的不透明 cursor。 */
export const EventsReadParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 目标线程，Profile/主体由已认证连接确定。 */
    threadId: z.string().min(1),
    /** 排除此边界，首次读取显式传入 0。 */
    afterSeq: ThreadEventCursorSchema,
    /** 可选页大小，默认值与实际上限由服务端配置决定。 */
    limit: PaginationLimitSchema.exactOptional(),
    /** 可选的包含上界；后续页沿用首个结果的 throughSeq。 */
    throughSeq: ThreadEventCursorSchema.exactOptional(),
  }),
).refine(
  (params) =>
    params.throughSeq === undefined || params.throughSeq >= params.afterSeq,
  { path: ['throughSeq'], error: '事件读取上界不能早于读取起点' },
)

/** events/read 的参数。 */
export type EventsReadParams = z.infer<typeof EventsReadParamsSchema>

/** 一个固定读取窗口中的有序事件页。 */
export const EventsReadResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 服务端绑定的可读 Profile。 */
    profileId: z.string().min(1),
    /** 此页唯一所属的 Thread。 */
    threadId: z.string().min(1),
    /** 此页实际使用的排除起点，客户端须与请求核对。 */
    afterSeq: ThreadEventCursorSchema,
    /** 本轮读取固定的包含上界，不是新事件的全局时钟。 */
    throughSeq: ThreadEventCursorSchema,
    /** 首期已知事实，不能混入未定义的控制事件。 */
    events: z.array(HarnessLifecycleEventSchema),
    /** 有后续页时为本页末事件序号，窗口读完时显式为 null。 */
    nextAfterSeq: ThreadEventCursorSchema.nullable(),
  }),
).superRefine((page, context) => {
  if (page.throughSeq < page.afterSeq) {
    context.addIssue({
      code: 'custom',
      path: ['throughSeq'],
      message: '事件页上界不能早于起点',
    })
  }
  let previousSeq = page.afterSeq
  const eventIds = new Set<string>()
  for (const [index, event] of page.events.entries()) {
    // 单页不跨授权范围，并要求严格递增；不假设序号连续相邻。
    for (const field of ['profileId', 'threadId'] as const) {
      if (event[field] !== page[field]) {
        context.addIssue({
          code: 'custom',
          path: ['events', index, field],
          message: '事件不属于本页的 Profile/Thread',
        })
      }
    }
    if (event.seq <= previousSeq || event.seq > page.throughSeq) {
      context.addIssue({
        code: 'custom',
        path: ['events', index, 'seq'],
        message: '事件必须严格递增且位于读取窗口内',
      })
    }
    if (eventIds.has(event.eventId)) {
      context.addIssue({
        code: 'custom',
        path: ['events', index, 'eventId'],
        message: '同一事件页不能重复使用 eventId',
      })
    }
    previousSeq = event.seq
    eventIds.add(event.eventId)
  }
  if (page.nextAfterSeq === null) return
  const lastEvent = page.events.at(-1)
  // 继续读取必须取得进展，空页不能发回一个无限重复的续读游标。
  if (
    lastEvent === undefined ||
    page.nextAfterSeq !== lastEvent.seq ||
    page.nextAfterSeq <= page.afterSeq ||
    page.nextAfterSeq >= page.throughSeq
  ) {
    context.addIssue({
      code: 'custom',
      path: ['nextAfterSeq'],
      message: '续读游标必须是窗口内已有进展的末事件序号',
    })
  }
})

/** events/read 的成功结果，区间完整性仍由查询服务保证。 */
export type EventsReadResult = z.infer<typeof EventsReadResultSchema>

/** 独立读取请求，参数对象必须显式提供。 */
export type EventsReadRequest = Omit<
  JsonRpcRequest<EventsReadParams>,
  'method' | 'params'
> & {
  /** 固定读取方法名。 */
  method: typeof EVENTS_READ_METHOD
  /** 必填数字游标与目标线程。 */
  params: EventsReadParams
}

/** 事件页的完整成功响应。 */
export type EventsReadSuccessResponse = JsonRpcSuccessResponse<EventsReadResult>

/** 校验完整事件读取请求。 */
export const EventsReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(EVENTS_READ_METHOD),
    params: EventsReadParamsSchema,
  }),
) satisfies z.ZodType<EventsReadRequest>

/** 校验完整事件读取成功响应。 */
export const EventsReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: EventsReadResultSchema,
  }),
) satisfies z.ZodType<EventsReadSuccessResponse>

/** 从客户端已经应用的 Thread 边界接续当前连接。 */
export const ThreadSubscribeParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 已授权的目标线程。 */
    threadId: z.string().min(1),
    /** 回补与实时交接的排除起点，不由服务端默认为最新值。 */
    afterSeq: ThreadEventCursorSchema,
  }),
)

/** thread/subscribe 的参数。 */
export type ThreadSubscribeParams = z.infer<typeof ThreadSubscribeParamsSchema>

/** 订阅建立凭据；throughSeq 表示交接水位，不表示客户端已收到这些事件。 */
export const ThreadSubscribeResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 服务端生成的当前连接订阅身份，每次成功订阅使用新 ID。 */
    subscriptionId: z.string().min(1),
    /** 服务端确认的 Profile 归属。 */
    profileId: z.string().min(1),
    /** 此订阅唯一所属的线程。 */
    threadId: z.string().min(1),
    /** 原始接续起点，必须与对应请求一致。 */
    afterSeq: ThreadEventCursorSchema,
    /** 原子建立 backlog/live 交接时的已提交包含水位。 */
    throughSeq: ThreadEventCursorSchema,
    /** 只确认绑定已建立，不是 Turn 运行状态。 */
    status: z.literal('subscribed'),
  }),
).refine((result) => result.throughSeq >= result.afterSeq, {
  path: ['throughSeq'],
  error: '订阅交接水位不能早于接续起点',
})

/** thread/subscribe 的成功结果。 */
export type ThreadSubscribeResult = z.infer<typeof ThreadSubscribeResultSchema>

/** 当前连接的独立订阅请求。 */
export type ThreadSubscribeRequest = Omit<
  JsonRpcRequest<ThreadSubscribeParams>,
  'method' | 'params'
> & {
  /** 固定订阅方法名。 */
  method: typeof THREAD_SUBSCRIBE_METHOD
  /** 必填线程与已应用边界。 */
  params: ThreadSubscribeParams
}

/** 建立订阅的完整成功响应。 */
export type ThreadSubscribeSuccessResponse =
  JsonRpcSuccessResponse<ThreadSubscribeResult>

/** 校验完整订阅请求，能力、限额与交接由后续服务执行。 */
export const ThreadSubscribeRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_SUBSCRIBE_METHOD),
    params: ThreadSubscribeParamsSchema,
  }),
) satisfies z.ZodType<ThreadSubscribeRequest>

/** 校验完整订阅成功响应。 */
export const ThreadSubscribeSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadSubscribeResultSchema,
  }),
) satisfies z.ZodType<ThreadSubscribeSuccessResponse>

/** 只释放预期订阅，避免旧面板取消新一代绑定。 */
export const ThreadUnsubscribeParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 预期订阅所属线程。 */
    threadId: z.string().min(1),
    /** 预期的当前连接订阅身份，不接受模糊的“全部取消”。 */
    subscriptionId: z.string().min(1),
  }),
)

/** thread/unsubscribe 的参数。 */
export type ThreadUnsubscribeParams = z.infer<
  typeof ThreadUnsubscribeParamsSchema
>

/** 取消结果只描述当前连接的指定绑定，不取消任何 Turn。 */
export const ThreadUnsubscribeResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 本次检查的线程。 */
    threadId: z.string().min(1),
    /** 本次检查的预期订阅。 */
    subscriptionId: z.string().min(1),
    /** 已释放或当前连接不存在该绑定，均不影响其他订阅。 */
    status: z.enum(['unsubscribed', 'not_found']),
  }),
)

/** thread/unsubscribe 的成功结果。 */
export type ThreadUnsubscribeResult = z.infer<
  typeof ThreadUnsubscribeResultSchema
>

/** 释放当前连接订阅的完整请求类型。 */
export type ThreadUnsubscribeRequest = Omit<
  JsonRpcRequest<ThreadUnsubscribeParams>,
  'method' | 'params'
> & {
  /** 固定取消订阅方法名。 */
  method: typeof THREAD_UNSUBSCRIBE_METHOD
  /** 必填预期线程与订阅身份。 */
  params: ThreadUnsubscribeParams
}

/** 取消订阅的完整成功响应。 */
export type ThreadUnsubscribeSuccessResponse =
  JsonRpcSuccessResponse<ThreadUnsubscribeResult>

/** 校验完整取消订阅请求。 */
export const ThreadUnsubscribeRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(THREAD_UNSUBSCRIBE_METHOD),
    params: ThreadUnsubscribeParamsSchema,
  }),
) satisfies z.ZodType<ThreadUnsubscribeRequest>

/** 校验完整取消订阅成功响应。 */
export const ThreadUnsubscribeSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: ThreadUnsubscribeResultSchema,
  }),
) satisfies z.ZodType<ThreadUnsubscribeSuccessResponse>

/** 单条订阅通知载荷，跨通知接续与绑定范围由 Client 核对。 */
export const ThreadEventParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 当前连接订阅身份，用于丢弃旧绑定的迟到通知。 */
    subscriptionId: z.string().min(1),
    /** 此通知接续的上一投递边界，不是 Item 增量的 previousSeq。 */
    afterSeq: ThreadEventCursorSchema,
    /** 已提交的已知持久事实，事实本身不携带传输身份。 */
    event: HarnessLifecycleEventSchema,
  }),
).refine((params) => params.event.seq > params.afterSeq, {
  path: ['event', 'seq'],
  error: '订阅通知必须携带投递边界之后的事件',
})

/** thread/event 的通知参数。 */
export type ThreadEventParams = z.infer<typeof ThreadEventParamsSchema>

/** 服务端通知没有 RPC id，取消订阅与执行终态分别处理。 */
export type ThreadEventNotification = Omit<
  JsonRpcNotification<ThreadEventParams>,
  'method' | 'params'
> & {
  /** 固定持久事实通知名。 */
  method: typeof THREAD_EVENT_METHOD
  /** 必填订阅身份、接续边界与事实。 */
  params: ThreadEventParams
}

/** 校验完整事件通知，拒绝请求 ID、响应字段和未知控制事件。 */
export const ThreadEventNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(THREAD_EVENT_METHOD),
    params: ThreadEventParamsSchema,
  }),
) satisfies z.ZodType<ThreadEventNotification>

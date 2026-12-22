import { z } from 'zod'
import { NativeWorkspaceGrantReceiptSchema } from '../native/workspace-grant'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { TurnReadParamsSchema, TurnStartResultSchema } from './turn'

const requestEnvelope = {
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: JsonRpcIdSchema,
}

/** 当前授予由签名扩展所在的 Host 决定，调用方省略 params。 */
export const WorkspaceReadCurrentGrantRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/grant/current'),
  }),
)

const WorkspaceReadCurrentGrantResultSchema = z.strictObject({
  workspaceId: NativeWorkspaceGrantReceiptSchema.shape.workspaceId.nullable(),
})

export type WorkspaceReadCurrentGrantResult = z.infer<
  typeof WorkspaceReadCurrentGrantResultSchema
>

export const WorkspaceReadCurrentGrantSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: WorkspaceReadCurrentGrantResultSchema,
    }),
  )

/** 旧观察省略参数。仅共享连接可申请本次实例标识，以便预览收起时归还。 */
const grantWatchOptions = z.strictObject({ releasable: z.literal(true) })
export type WorkspaceReadGrantWatchOptions = z.infer<typeof grantWatchOptions>
export const WorkspaceReadGrantWatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/grant/watch'),
    params: grantWatchOptions.exactOptional(),
  }),
)

const WorkspaceReadGrantWatchResultSchema = z.strictObject({
  status: z.literal('watching'),
  watchId: z.uuidv4().exactOptional(),
})

export type WorkspaceReadGrantWatchResult = z.infer<
  typeof WorkspaceReadGrantWatchResultSchema
>

export const WorkspaceReadGrantWatchSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: WorkspaceReadGrantWatchResultSchema,
    }),
  )

const grantRelease = z.strictObject({ watchId: z.uuidv4() })
export type WorkspaceReadGrantUnwatchParams = z.infer<typeof grantRelease>
export const WorkspaceReadGrantUnwatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/grant/unwatch'),
    params: grantRelease,
  }),
)
const released = z.strictObject({
  status: z.enum(['unsubscribed', 'not_found']),
})
export type WorkspaceReadGrantUnwatchResult = z.infer<typeof released>
export const WorkspaceReadGrantUnwatchSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...requestEnvelope,
      result: released,
    }),
  )

/** 通知仅使快照失效，授予及身份仍由原查询返回。 */
export const WORKSPACE_READ_GRANT_CHANGED = 'workspace/read/grant/changed'
export const WorkspaceReadGrantChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(WORKSPACE_READ_GRANT_CHANGED),
  }),
)

/** 只创建固定用途的根 Thread，省略 params。 */
export const WorkspaceReadThreadCreateRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/thread/create'),
  }),
)

/** 持久重试必须保留原工作区、目标 Thread、请求键和相对路径。 */
export const WorkspaceReadStartParamsSchema = z.strictObject({
  threadId: z.string().min(1),
  clientRequestId: z.string().min(1),
  workspaceId: NativeWorkspaceGrantReceiptSchema.shape.workspaceId,
  path: z.string().min(1),
})

export type WorkspaceReadStartParams = z.infer<
  typeof WorkspaceReadStartParamsSchema
>

/** 路径的工作区边界仍由原文件工具和持有根句柄的后端校验。 */
export const WorkspaceReadStartRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/start'),
    params: WorkspaceReadStartParamsSchema,
  }),
)

/** 只按同一份完整请求核对既有接纳凭据。 */
export const WorkspaceReadAdmissionRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/admission'),
    params: WorkspaceReadStartParamsSchema,
  }),
)

const WorkspaceReadAdmissionResultSchema = z.strictObject({
  /** null 仅描述本次读取未见已提交的接纳记录。 */
  receipt: TurnStartResultSchema.nullable(),
})

export type WorkspaceReadAdmissionResult = z.infer<
  typeof WorkspaceReadAdmissionResultSchema
>

export const WorkspaceReadAdmissionSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    result: WorkspaceReadAdmissionResultSchema,
  }),
)

export const WORKSPACE_READ_PREVIEW_BYTES = 8192
export const WORKSPACE_READ_MAX_BYTES = 1024 * 1024
const encoder = new TextEncoder()

/** 用原 Turn 定位已结算的结果，工作区引用取自原账本。 */
export const WorkspaceReadResultRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    method: z.literal('workspace/read/result'),
    params: TurnReadParamsSchema,
  }),
)

/** 预览以实际 UTF-8 字节数为准，空文件也有确定结果。 */
export const WorkspaceReadResultSchema = z
  .strictObject({
    ...TurnReadParamsSchema.out.shape,
    text: z.string().max(WORKSPACE_READ_PREVIEW_BYTES),
    bytes: z.int().min(0).max(WORKSPACE_READ_MAX_BYTES),
    omittedBytes: z.int().min(0).max(WORKSPACE_READ_MAX_BYTES),
  })
  .refine(({ text, bytes, omittedBytes }) => {
    const size = encoder.encode(text).length
    return size <= WORKSPACE_READ_PREVIEW_BYTES && size + omittedBytes === bytes
  }, '预览字节数不匹配')

export type WorkspaceReadResult = z.infer<typeof WorkspaceReadResultSchema>

export const WorkspaceReadResultSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...requestEnvelope,
    result: WorkspaceReadResultSchema,
  }),
)

import { z } from 'zod'
import type {
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcSuccessResponse,
} from '../rpc/messages'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { HARNESS_PROTOCOL_VERSION, JSON_RPC_VERSION } from '../rpc/version'
import {
  HarnessCapabilitiesSchema,
  InitializeClientCapabilitiesSchema,
} from './capabilities'

/** 初始化请求的方法名。 */
export const INITIALIZE_METHOD = 'initialize' as const

/** 客户端确认初始化完成的通知名。 */
export const INITIALIZED_METHOD = 'initialized' as const

/** 客户端自报信息，用于展示和诊断，不作为授权依据。 */
export const ClientInfoSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 客户端的稳定名称。 */
    name: z.string().min(1),
    /** 客户端软件版本。 */
    version: z.string().min(1),
    /** 可选的展示名称。 */
    title: z.string().exactOptional(),
  }),
)

/** 客户端信息。 */
export type ClientInfo = z.infer<typeof ClientInfoSchema>

/** 服务端软件信息，与协议版本分开管理。 */
export const ServerInfoSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 服务端的稳定名称。 */
    name: z.string().min(1),
    /** 服务端软件版本。 */
    version: z.string().min(1),
  }),
)

/** 服务端信息。 */
export type ServerInfo = z.infer<typeof ServerInfoSchema>

/** Host 为已认证连接绑定的身份，客户端不能通过初始化参数指定。 */
export const InitializeSessionSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 当前连接身份，重连时重新建立。 */
    connectionId: z.string().min(1),
    /** 宿主确认的 Profile 身份。 */
    profileId: z.string().min(1),
    /** 宿主认证的权限主体。 */
    subjectId: z.string().min(1),
  }),
)

/** 初始化返回的已绑定会话身份。 */
export type InitializeSession = z.infer<typeof InitializeSessionSchema>

/** 初始化参数；首期只接受当前 Harness 协议版本。 */
export const InitializeParamsSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 请求使用的 Harness 应用协议版本。 */
    protocolVersion: z.literal(HARNESS_PROTOCOL_VERSION),
    /** 客户端软件信息。 */
    clientInfo: ClientInfoSchema,
    /** 可选功能声明，省略时不声明这些客户端能力。 */
    capabilities: InitializeClientCapabilitiesSchema.exactOptional(),
  }),
)

/** initialize 方法的参数。 */
export type InitializeParams = z.infer<typeof InitializeParamsSchema>

/** 初始化成功结果，由 Host 填入真实版本、身份和能力。 */
export const InitializeResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    /** 当前接受的 Harness 应用协议版本。 */
    protocolVersion: z.literal(HARNESS_PROTOCOL_VERSION),
    /** Host 当前发布的事件 Schema 版本，客户端另行检查支持范围。 */
    eventSchemaVersion: z.int().positive(),
    /** 当前 Host 启动实例标识。 */
    hostEpoch: z.string().min(1),
    /** 服务端软件信息。 */
    serverInfo: ServerInfoSchema,
    /** 宿主认证并绑定的会话身份。 */
    session: InitializeSessionSchema,
    /** 此连接可见的运行时能力与限制。 */
    capabilities: HarnessCapabilitiesSchema,
  }),
)

/** initialize 方法的成功结果。 */
export type InitializeResult = z.infer<typeof InitializeResultSchema>

/** initialize 请求必须携带参数和请求 ID。 */
export type InitializeRequest = Omit<
  JsonRpcRequest<InitializeParams>,
  'method' | 'params'
> & {
  /** 固定初始化方法名。 */
  method: typeof INITIALIZE_METHOD
  /** 必填的初始化参数。 */
  params: InitializeParams
}

/** initialize 的成功响应，复用通用 RPC 响应格式。 */
export type InitializeSuccessResponse = JsonRpcSuccessResponse<InitializeResult>

/** initialized 是不携带参数和 ID 的确认通知。 */
export type InitializedNotification = Omit<
  JsonRpcNotification,
  'method' | 'params'
> & {
  /** 固定初始化完成通知名。 */
  method: typeof INITIALIZED_METHOD
  /** 此通知省略参数。 */
  params?: never
}

/** 完整初始化请求校验，复用 RPC 版本、ID 和 JSON 值检查。 */
export const InitializeRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(INITIALIZE_METHOD),
    params: InitializeParamsSchema,
  }),
) satisfies z.ZodType<InitializeRequest>

/** 完整初始化成功响应校验。 */
export const InitializeSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: InitializeResultSchema,
  }),
) satisfies z.ZodType<InitializeSuccessResponse>

/** 初始化完成通知校验，严格要求省略 params 与 id。 */
export const InitializedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(INITIALIZED_METHOD),
  }),
) satisfies z.ZodType<InitializedNotification>

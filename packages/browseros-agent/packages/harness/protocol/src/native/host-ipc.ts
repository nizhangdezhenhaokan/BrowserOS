import { z } from 'zod'
import { HEALTH_PING_METHOD } from '../app/health'
import type { JsonRpcSuccessResponse } from '../rpc/messages'
import { JsonRpcIdSchema, JsonRpcRequestSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { NATIVE_BROWSER_GATEWAY } from './browser-gateway'
import { NATIVE_CLIENT_CONNECTION } from './client-connection'
import { NativeProfileBindingSchema } from './profile-binding'
import { NATIVE_WORKSPACE_GRANT_CAPABILITY } from './workspace-grant'

/** 私有 IPC 独立演进，帧限额不含 LF。 */
export const HOST_IPC_VERSION = 1
export const HOST_IPC_MAX_FRAME_BYTES = 64 * 1024
export const HOST_IPC_HANDSHAKE_METHOD = 'native/handshake'

/** Chromium 进程身份与每次启动身份来自可信启动参数。 */
export const HostIpcLaunchIdentitySchema = z.strictObject({
  browserEpoch: z.uuid(),
  launchId: z.uuid(),
  profileBinding: NativeProfileBindingSchema.exactOptional(),
})
export type HostIpcLaunchIdentity = z.infer<typeof HostIpcLaunchIdentitySchema>

export const HostIpcHandshakeRequestSchema = JsonRpcRequestSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal(HOST_IPC_HANDSHAKE_METHOD),
    params: HostIpcLaunchIdentitySchema.extend({
      ipcVersion: z.int(),
      browserGateway: z.literal(NATIVE_BROWSER_GATEWAY).exactOptional(),
      clientConnection: z.literal(NATIVE_CLIENT_CONNECTION).exactOptional(),
      workspaceGrant: z
        .literal(NATIVE_WORKSPACE_GRANT_CAPABILITY)
        .exactOptional(),
    }),
  }),
)

/** 公告本连接实际可调用的方法与字节限额。 */
export const HostIpcHandshakeResultSchema = HostIpcLaunchIdentitySchema.extend({
  ipcVersion: z.literal(HOST_IPC_VERSION),
  hostEpoch: z.uuid(),
  capabilities: z.strictObject({
    methods: z.tuple([z.literal(HEALTH_PING_METHOD)]),
    maxFrameBytes: z.literal(HOST_IPC_MAX_FRAME_BYTES),
    browserGateway: z.literal(NATIVE_BROWSER_GATEWAY).exactOptional(),
    clientConnection: z.literal(NATIVE_CLIENT_CONNECTION).exactOptional(),
    workspaceGrant: z
      .literal(NATIVE_WORKSPACE_GRANT_CAPABILITY)
      .exactOptional(),
  }),
})
export type HostIpcHandshakeResponse = JsonRpcSuccessResponse<
  z.infer<typeof HostIpcHandshakeResultSchema>
>

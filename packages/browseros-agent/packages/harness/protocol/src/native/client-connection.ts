import { z } from 'zod'

export const NATIVE_CLIENT_CONNECTION = 'client-connection/v1'
export const NATIVE_CLIENT_CONNECT = 'native/client.connect'
export const NATIVE_CLIENT_WEBSOCKET_PROTOCOL = 'browseros.harness.v1'
export const NATIVE_CLIENT_TICKET_PREFIX = 'ticket.'

/** 扩展身份来自 Chromium，启动 Profile 和主体由私有握手固定。 */
export const NativeClientConnectParamsSchema = z.strictObject({
  extensionId: z.string().regex(/^[a-p]{32}$/),
})

export const NativeClientTicketSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/** 只公告实绑端口，扩展使用固定 loopback 地址和路径。 */
export const NativeClientConnectionSchema = z.strictObject({
  port: z.int().min(1).max(65535),
  hostEpoch: z.uuid(),
  ticket: NativeClientTicketSchema,
  expiresAt: z.int().positive(),
})
export type NativeClientConnection = z.infer<
  typeof NativeClientConnectionSchema
>

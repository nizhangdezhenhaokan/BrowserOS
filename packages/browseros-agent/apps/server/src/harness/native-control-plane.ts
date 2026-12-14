import type { HostControlPlane } from '@browseros/harness-boot/lifecycle/host-runtime'
import {
  NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
  NativeClientConnectParamsSchema,
} from '@browseros/harness-protocol/native/client-connection'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import { createNativeClientTickets } from './native-client-ticket'
import {
  createHarnessWebSocket,
  type HarnessWebSocketOptions,
} from './websocket'

export interface NativeClientControlOptions
  extends Omit<HarnessWebSocketOptions, 'hostEpoch' | 'ticketUpgrade'> {
  /** 可信装配指定本产品的扩展身份，缺省保留原认证入口。 */
  readonly extensionId?: string
  /** 由可信入口发布地址，Host 就绪后才调用。 */
  readonly onListening?: (url: URL) => void
}

/** 两个入口由同一 Boot 挂载，Client 会话沿用本次 Chromium 启动主体。 */
export function createNativeControlPlane(
  stdio: HostControlPlane,
  hostEpoch: string,
  binding: NativeProfileBinding | undefined,
  {
    authenticate,
    extensionId,
    onListening,
    ...options
  }: NativeClientControlOptions,
  getSignedControls?: NonNullable<
    HarnessWebSocketOptions['ticketUpgrade']
  >['getSignedControls'],
) {
  if (!binding)
    throw new Error('Native Client control requires a launch profile binding')
  const tickets =
    extensionId === undefined
      ? undefined
      : createNativeClientTickets(
          NativeClientConnectParamsSchema.parse({ extensionId }).extensionId,
          hostEpoch,
        )
  if (
    tickets &&
    !options.allowedOrigins.includes(`chrome-extension://${extensionId}`)
  )
    throw new Error('Native Client extension must have an allowed Origin')

  const websocket = createHarnessWebSocket({
    ...options,
    hostEpoch,
    ...(tickets && {
      ticketUpgrade: {
        protocol: NATIVE_CLIENT_WEBSOCKET_PROTOCOL,
        authenticate: (request, port) =>
          tickets.redeem(request, port) ? binding : null,
        ...(getSignedControls && { getSignedControls }),
      },
    }),
    authenticate(request) {
      const principal = authenticate(request)
      // 核验凭据后，会话读取固定的启动绑定。
      return principal && sameNativeProfileBinding(binding, principal)
        ? binding
        : null
    },
  })

  const controlPlane: HostControlPlane = {
    async start(context) {
      await stdio.start(context)
      context.signal.throwIfAborted()
      await websocket.start(context)
    },
    async close() {
      tickets?.close()
      // 挂载失败也要收尾已启动的入口，等待两边清理结果再交还 Boot。
      const results = await Promise.allSettled([
        Promise.resolve().then(() => stdio.close()),
        Promise.resolve().then(() => websocket.close()),
      ])
      const errors = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      )
      if (errors.length)
        throw new AggregateError(errors, 'Native control plane close failed')
    },
  }
  return {
    controlPlane,
    issueTicket(extensionId: string) {
      const endpoint = websocket.url()
      if (!endpoint) return null
      return tickets?.issue(extensionId, Number(endpoint.port || 80)) ?? null
    },
    closeTickets() {
      tickets?.close()
    },
    publishEndpoint() {
      const url = websocket.url()
      if (url) onListening?.(url)
    },
  }
}

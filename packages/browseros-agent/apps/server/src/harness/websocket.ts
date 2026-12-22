import { randomUUID } from 'node:crypto'
import {
  createHarnessAppServer,
  type HarnessAppConnection,
  type HarnessAppPeer,
  type HarnessAppServerOptions,
  RESERVED_CONTROL_REQUESTS,
} from '@browseros/harness-app-server/server'
import type {
  HostControlPlane,
  HostControlPlaneContext,
} from '@browseros/harness-boot/lifecycle/host-lifecycle'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import { TransportCapabilitiesSchema } from '@browseros/harness-protocol/app/capabilities'
import {
  type InitializeSession,
  InitializeSessionSchema,
} from '@browseros/harness-protocol/app/initialize'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { websocketFrames } from '@browseros/harness-protocol/rpc/websocket-framing'
import {
  ARTIFACT_DOWNLOAD_PREFIX,
  createArtifactDownloadHandler,
} from './artifact-download'

type SignedControls = Pick<
  HarnessAppPeer,
  | 'listAgents'
  | 'readExpertSkills'
  | 'watchAgents'
  | 'readThreadTurn'
  | 'readAgentExecution'
  | 'locateThreadTurn'
  | 'inspection'
  | 'background'
  | 'serviceCatalog'
  | 'watchThreadList'
  | 'watchHistory'
  | 'watchDiscovery'
  | 'refreshAgents'
  | 'expertRegistration'
  | 'readExpertSettings'
  | 'setExpertEnabled'
  | 'workspaceRead'
  | 'browserTurn'
  | 'chatTurn'
  | 'expertTurn'
>

export interface HarnessWebSocketOptions
  extends Pick<
    HarnessAppServerOptions,
    'hostEpoch' | 'serverInfo' | 'maxPendingRequests'
  > {
  readonly port: number
  readonly allowedOrigins: readonly string[]
  /** 宿主验证凭据并绑定 Profile；没有凭据或无权访问时返回 null。 */
  readonly authenticate: (request: Request) => ExecutionPrincipal | null
  /** 浏览器连接票只在 WebSocket 升级使用，不进入 HTTP 下载认证。 */
  readonly ticketUpgrade?: {
    readonly protocol: string
    readonly authenticate: (
      request: Request,
      port: number,
    ) => ExecutionPrincipal | null
    /** 由产品装配绑定，仅在本次连接成功兑换票后取用。 */
    readonly getSignedControls?: () => SignedControls
  }
  readonly maxConnections: number
  readonly maxMessageBytes: number
  readonly maxSubscriptionsPerConnection: number
  readonly maxBufferedBytes: number
  /** 只读产品连接不公告进程内执行驱动。 */
  readonly advertiseDrivers?: false
  /** 正式 Native Host 的历史正文只交付给兑换一次性票的连接。 */
  readonly signedHistoryOnly?: true
}

interface SocketData {
  readonly session: InitializeSession
  readonly signedControls?: SignedControls
  drained?: () => void
  connection?: HarnessAppConnection
}

/** 同一套接字一次发送一条逻辑消息。每个在途 RPC 和订阅最多占一个发送位置。 */
function socketWriter(
  ws: Bun.ServerWebSocket<SocketData>,
  frameBytes: number,
  capacity: number,
): HarnessAppPeer['send'] {
  let tail = Promise.resolve(true)
  let pending = 0
  return (message, replaceRevoked) => {
    if (pending >= capacity) return false
    pending++
    tail = tail
      .then(async (previous) => {
        if (!previous || ws.readyState !== 1) return false
        // 等待发送队列期间仍可能撤权，发布第一帧前可替换同请求的响应。
        for (const frame of websocketFrames(
          JSON.stringify(replaceRevoked?.() ?? message),
          frameBytes,
        )) {
          const sent =
            typeof frame === 'string'
              ? ws.sendText(frame)
              : ws.sendBinary(frame)
          if (sent === 0) return false
          // Bun 已接受产生背压的帧，下一帧等 drain。断线也须唤醒等待者。
          if (sent < 0) {
            await new Promise<void>((resolve) => {
              ws.data.drained = resolve
            })
            if (ws.readyState !== 1) return false
          }
        }
        return true
      })
      .finally(() => {
        pending--
      })
    return tail
  }
}

/** 独立的 loopback Host 控制面，由 Boot 管理启动、接纳门禁和关闭顺序。 */
export function createHarnessWebSocket(
  options: HarnessWebSocketOptions,
): HostControlPlane & {
  readonly url: () => URL | null
} {
  const origins = new Set(options.allowedOrigins)
  const transport = TransportCapabilitiesSchema.parse({
    kind: 'websocket',
    subscriptions: true,
    maxMessageBytes: options.maxMessageBytes,
    maxSubscriptionsPerConnection: options.maxSubscriptionsPerConnection,
  })
  for (const limit of [
    options.maxConnections,
    options.maxBufferedBytes,
    options.maxPendingRequests,
  ]) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('Host 容量必须是正安全整数')
  }
  const sockets = new Set<SocketData>()
  let server: Bun.Server<SocketData> | undefined
  let app: ReturnType<typeof createHarnessAppServer> | undefined
  let closing: Promise<void> | undefined

  function authenticate(
    request: Request,
    resolve = options.authenticate,
  ): InitializeSession | null {
    try {
      const identity = resolve(request)
      if (!identity) return null
      const session = InitializeSessionSchema.safeParse({
        connectionId: randomUUID(),
        profileId: identity.profileId,
        subjectId: identity.subjectId,
      })
      return session.success ? session.data : null
    } catch {
      // Host 认证失败统一拒绝，避免泄漏凭据或原始异常。
      return null
    }
  }

  const downloads = createArtifactDownloadHandler(
    authenticate,
    origins,
    options.maxPendingRequests,
  )

  /** 服务就绪后，只把已装配的授权读取借给连接层。 */
  function createApp(
    services: NonNullable<ReturnType<HostControlPlaneContext['getServices']>>,
  ) {
    return createHarnessAppServer({
      hostEpoch: options.hostEpoch,
      serverInfo: options.serverInfo,
      maxPendingRequests: options.maxPendingRequests,
      drivers:
        options.advertiseDrivers === false ? [] : services.driverDescriptors,
      runtime: {
        ...services.facade,
        async readHistory(caller, params, readOptions) {
          if (
            options.signedHistoryOnly &&
            (caller.type !== 'connection' ||
              !Array.from(sockets).some(
                ({ session, signedControls }) =>
                  signedControls &&
                  session.connectionId === caller.session.connectionId,
              ))
          ) {
            return {
              ok: false,
              error: {
                message: '历史对话需要签名连接',
                data: {
                  code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
                  retryable: false,
                },
              },
            }
          }
          return services.facade.readHistory(caller, params, readOptions)
        },
        // 只向 RPC 借出已装配的授权读取入口。
        ...(services.listModels && { listModels: services.listModels }),
        ...(services.readPlugins && { readPlugins: services.readPlugins }),
        ...(services.readDiagnostics && {
          readDiagnostics: services.readDiagnostics,
        }),
        ...(services.exportRollout && {
          exportRollout: services.exportRollout,
        }),
        ...(services.exportDiagnostics && {
          exportDiagnostics: services.exportDiagnostics,
        }),
        ...(services.respondApproval && {
          respondApproval: services.respondApproval,
        }),
      },
    })
  }

  function upgrade(
    request: Request,
    listener: Bun.Server<SocketData>,
    services: NonNullable<ReturnType<HostControlPlaneContext['getServices']>>,
  ): Response | undefined {
    const ticketUpgrade = options.ticketUpgrade
    const offered = request.headers.get('sec-websocket-protocol')
    const useTicket =
      ticketUpgrade &&
      offered?.split(',').some((part) => part.trim() === ticketUpgrade.protocol)
    // 在凭据消费前确认容量，旧入口原有的认证顺序保持不变。
    if (useTicket && sockets.size >= options.maxConnections)
      return new Response(null, { status: 429 })
    const session = useTicket
      ? authenticate(request, (current) =>
          ticketUpgrade.authenticate(current, listener.port ?? 0),
        )
      : authenticate(request)
    if (!session) return new Response(null, { status: 401 })
    if (sockets.size >= options.maxConnections)
      return new Response(null, { status: 429 })

    app ??= createApp(services)
    const signedControls = useTicket
      ? ticketUpgrade.getSignedControls?.()
      : undefined
    const data: SocketData = {
      session,
      ...(signedControls && { signedControls }),
    }
    sockets.add(data)
    const headers = useTicket
      ? { 'sec-websocket-protocol': ticketUpgrade.protocol }
      : undefined
    if (listener.upgrade(request, { data, ...(headers && { headers }) }))
      return undefined
    sockets.delete(data)
    return new Response(null, { status: 400 })
  }

  function mount({ getServices, signal }: HostControlPlaneContext) {
    signal.throwIfAborted()
    if (server || closing) throw new Error('Harness WebSocket 已启动或关闭')

    // 两条协议入口在同一 Host 就绪及关闭边界内接纳。
    const readyServices = () =>
      closing || signal.aborted ? null : getServices()

    server = Bun.serve<SocketData>({
      hostname: '127.0.0.1',
      port: options.port,
      fetch(request, listener) {
        const path = new URL(request.url).pathname
        if (path.startsWith(ARTIFACT_DOWNLOAD_PREFIX)) {
          return downloads.handle(
            request,
            path,
            readyServices()?.downloadArtifact ?? null,
            signal,
          )
        }
        if (path !== '/harness/ws') return new Response(null, { status: 404 })
        if (
          request.method !== 'GET' ||
          request.headers.get('upgrade')?.toLowerCase() !== 'websocket'
        )
          return new Response(null, { status: 426 })
        const origin = request.headers.get('origin')
        if (!origin || !origins.has(origin))
          return new Response(null, { status: 403 })
        const services = readyServices()
        if (!services) return new Response(null, { status: 503 })
        return upgrade(request, listener, services)
      },
      websocket: {
        maxPayloadLength: transport.maxMessageBytes,
        backpressureLimit: options.maxBufferedBytes,
        closeOnBackpressureLimit: true,
        open(ws) {
          if (!app || !readyServices()) {
            ws.close(1001)
            return
          }
          try {
            ws.data.connection = app.connect({
              session: ws.data.session,
              transport,
              ...ws.data.signedControls,
              send: socketWriter(
                ws,
                Math.min(transport.maxMessageBytes, options.maxBufferedBytes),
                options.maxPendingRequests +
                  RESERVED_CONTROL_REQUESTS +
                  transport.maxSubscriptionsPerConnection +
                  1,
              ),
              close() {
                ws.close(1001)
              },
            })
          } catch {
            ws.close(1011)
          }
        },
        message(ws, text) {
          if (!readyServices()) {
            ws.close(1001)
          } else if (typeof text !== 'string') {
            ws.close(1003)
          } else {
            void ws.data.connection?.receive(text).catch(() => ws.close(1011))
          }
        },
        drain(ws) {
          ws.data.drained?.()
          delete ws.data.drained
        },
        close(ws) {
          ws.data.drained?.()
          delete ws.data.drained
          const done = ws.data.connection?.disconnect()
          if (done) {
            // 归还前等待正在退出的 RPC 和订阅，重连无法扩大容量。
            void done.then(
              () => sockets.delete(ws.data),
              () => {},
            )
          } else sockets.delete(ws.data)
        },
      },
    })
  }

  return Object.freeze({
    async start(context: HostControlPlaneContext) {
      mount(context)
    },
    url() {
      if (!server || closing) return null
      return new URL('/harness/ws', server.url.href.replace(/^http/, 'ws'))
    },
    close() {
      closing ??= Promise.resolve().then(async () => {
        await Promise.all([app?.close(), server?.stop(true), downloads.drain()])
        sockets.clear()
      })
      return closing
    },
  })
}

import {
  INITIALIZE_METHOD,
  INITIALIZED_METHOD,
  type InitializeParams,
  InitializeParamsSchema,
  type InitializeResult,
} from '@browseros/harness-protocol/app/initialize'
import type {
  HarnessRequestMethod,
  HarnessRequestParams,
  HarnessRequestResult,
  HarnessServerNotification,
} from '@browseros/harness-protocol/app/methods'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { HARNESS_PROTOCOL_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRpcRequests } from './rpc/requests'
import { createThreadReads } from './services/thread-reads'
import { createThreadSubscriptions } from './subscriptions/thread-subscriptions'
import {
  connectHarnessWebSocket,
  type WebSocketTransportOptions,
} from './transports/websocket'

export { JsonRpcResponseError } from './rpc/requests'
export type { ThreadEventConsumer } from './subscriptions/thread-subscriptions'

type BusinessMethod = Exclude<HarnessRequestMethod, typeof INITIALIZE_METHOD>

export interface HarnessClientOptions
  extends Omit<InitializeParams, 'protocolVersion'>,
    Pick<
      WebSocketTransportOptions,
      'url' | 'createSocket' | 'maxReassembledBytes'
    > {
  /** 从打开 socket 到发送 initialized 的总时限，默认 10 秒。 */
  readonly handshakeTimeoutMs?: number
  /** 在把连接标为已初始化前，由宿主核对本次发现的身份。 */
  readonly validateInitialization?: (initialization: InitializeResult) => void
  /** 同步接收当前就绪连接的已校验通知。 */
  readonly onNotification?: (notification: HarnessServerNotification) => void
  /** 每个 Thread 等待应用的事件数，默认 128。 */
  readonly maxQueuedEventsPerThread?: number
}

interface Connection {
  readonly lifetime: AbortController
  readonly task: Promise<InitializeResult>
  ready?: {
    readonly initialization: InitializeResult
    readonly rpc: ReturnType<typeof createRpcRequests>
    readonly signal: AbortSignal
  }
}

/** 创建一个显式管理连接和应用握手的 Harness Client。 */
export function createHarnessClient({
  url,
  createSocket,
  maxReassembledBytes,
  clientInfo,
  capabilities,
  handshakeTimeoutMs = 10_000,
  validateInitialization,
  onNotification,
  maxQueuedEventsPerThread = 128,
}: HarnessClientOptions) {
  if (
    !Number.isInteger(handshakeTimeoutMs) ||
    handshakeTimeoutMs <= 0 ||
    handshakeTimeoutMs > 2_147_483_647
  ) {
    throw new RangeError('Harness Client 握手时限超出计时器范围')
  }
  if (
    !Number.isSafeInteger(maxQueuedEventsPerThread) ||
    maxQueuedEventsPerThread < 1
  )
    throw new RangeError('Harness Client 订阅队列容量必须为正安全整数')
  const params = InitializeParamsSchema.parse({
    protocolVersion: HARNESS_PROTOCOL_VERSION,
    clientInfo,
    ...(capabilities === undefined ? {} : { capabilities }),
  })
  let current: Connection | undefined
  let closeReason: Error | undefined
  const subscriptions = createThreadSubscriptions(
    requireReadyConnection,
    (ready, reason) => {
      const connection = current
      if (connection?.ready === ready) stop(connection, reason)
    },
    maxQueuedEventsPerThread,
  )

  function stop(connection: Connection, reason: unknown) {
    // 旧连接迟到的关闭只能收尾自己的等待，不能清除新连接。
    if (current === connection) current = undefined
    if (connection.ready) subscriptions.disconnect(connection.ready)
    if (!connection.lifetime.signal.aborted) connection.lifetime.abort(reason)
  }

  async function initialize(connection: Connection) {
    const signal = connection.lifetime.signal
    let rpc: ReturnType<typeof createRpcRequests> | undefined
    const timer = setTimeout(() => {
      stop(connection, new Error('Harness Client 握手超时'))
    }, handshakeTimeoutMs)

    try {
      const transport = await connectHarnessWebSocket({
        url,
        createSocket,
        maxReassembledBytes,
        signal,
        onMessage(text) {
          if (current !== connection) return
          if (!rpc) throw new Error('Harness Client 在握手前收到消息')
          const notification = rpc.receive(text)
          if (!notification) return
          if (!connection.ready)
            throw new Error('Harness Client 在握手完成前收到通知')
          // 授予提示没有 Thread 游标，只交给通知观察者。
          if (notification.method === 'thread/event')
            subscriptions.receive(connection.ready, notification.params)
          onNotification?.(structuredClone(notification))
        },
      })
      transport.signal.throwIfAborted()
      transport.signal.addEventListener(
        'abort',
        () => stop(connection, transport.signal.reason),
        { once: true },
      )
      const encoder = new TextEncoder()
      let maxMessageBytes: number | undefined
      const requests = createRpcRequests({
        signal: transport.signal,
        send(text) {
          // 以序列化后的 UTF-8 字节数校验，超限在进入 socket 前拒绝。
          if (maxMessageBytes !== undefined) {
            const byteLength = encoder.encode(text).byteLength
            if (byteLength > maxMessageBytes)
              throw new RangeError(
                `Harness 上行消息为 ${byteLength} 字节，超过 Host 上限 ${maxMessageBytes} 字节`,
              )
          }
          transport.send(text)
        },
      })
      rpc = requests

      const initialization = await requests.request(INITIALIZE_METHOD, params, {
        onResult(initialization) {
          // RPC Schema 已校验协议版本，事件版本由 Client 的消费能力决定。
          if (
            initialization.eventSchemaVersion !== HARNESS_EVENT_SCHEMA_VERSION
          )
            throw new Error(
              `Harness Client 不支持事件版本 ${initialization.eventSchemaVersion}`,
            )
          signal.throwIfAborted()
          validateInitialization?.(initialization)
          maxMessageBytes =
            initialization.capabilities.transport.maxMessageBytes
          requests.notify(INITIALIZED_METHOD)
          signal.throwIfAborted()
          connection.ready = { initialization, rpc: requests, signal }
        },
      })
      clearTimeout(timer)
      signal.throwIfAborted()
      if (connection.ready) await subscriptions.restore(connection.ready)
      signal.throwIfAborted()
      return initialization
    } catch (reason) {
      stop(connection, reason)
      throw reason
    } finally {
      clearTimeout(timer)
    }
  }

  async function connect(): Promise<InitializeResult> {
    if (closeReason) throw closeReason
    // 先登记连接代际，再调用外部工厂。并发 connect 共享握手。
    if (!current) {
      const connection: Connection = {
        lifetime: new AbortController(),
        task: Promise.resolve().then(() => initialize(connection)),
      }
      current = connection
    }
    const connection = current
    // 历史安装等恢复回调可以复用已握手连接，避免等待自身完成。
    const initialization = await (connection.ready?.initialization ??
      connection.task)
    connection.lifetime.signal.throwIfAborted()
    return structuredClone(initialization)
  }

  function reconnect(): Promise<InitializeResult> {
    if (current) stop(current, new Error('Harness Client 正在重连'))
    return connect()
  }

  function requireReadyConnection() {
    if (closeReason) throw closeReason
    const connection = current?.ready
    if (!connection) throw new Error('Harness Client 尚未完成握手')
    return connection
  }

  async function request<M extends BusinessMethod>(
    method: M,
    params: NoInfer<HarnessRequestParams<M>>,
    options?: { readonly signal?: AbortSignal },
  ): Promise<HarnessRequestResult<M>> {
    const connection = requireReadyConnection()
    if (Object.is(method, INITIALIZE_METHOD))
      throw new Error('Harness Client 由 connect 管理初始化')
    return connection.rpc.request(method, params, options)
  }

  return {
    ...createThreadReads(requireReadyConnection),
    subscribeThread: subscriptions.subscribeThread,
    connect,
    reconnect,
    request,
    get initialization(): InitializeResult | undefined {
      const initialization = current?.ready?.initialization
      // 隔离调用方对 Host 会话身份和能力快照的修改。
      return initialization && structuredClone(initialization)
    },
    get connectionSignal(): AbortSignal | undefined {
      return current?.lifetime.signal
    },
    close() {
      closeReason ??= new Error('Harness Client 已关闭')
      subscriptions.close()
      if (current) stop(current, closeReason)
    },
  }
}

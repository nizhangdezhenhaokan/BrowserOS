import { createWebSocketMessageDecoder } from '@browseros/harness-protocol/rpc/websocket-framing'

export interface WebSocketTransportOptions {
  readonly url: string | URL
  /** 调用方提供 socket 及宿主要求的认证方式。 */
  readonly createSocket: (
    url: string | URL,
    signal?: AbortSignal,
  ) => WebSocket | Promise<WebSocket>
  /** 本地允许重组的完整下行消息字节数。 */
  readonly maxReassembledBytes: number
  /** 按到达顺序同步接收完整文本，RPC 解析由调用方负责。 */
  readonly onMessage: (text: string) => void
  /** 可取消打开中的 socket，也可关闭已经打开的传输。 */
  readonly signal?: AbortSignal
}

export interface WebSocketTransport {
  /** 本地传输结束时同步 abort，reason 保留首次结束的原因。 */
  readonly signal: AbortSignal
  /** 发送一条已序列化的 RPC 文本。 */
  send(text: string): void
  /** 幂等地结束本地传输并发起 socket 关闭。 */
  close(): void
}

/** 等待异步凭据期间也及时响应取消，迟到的连接只归原等待者清理。 */
function awaitSocket(opening: Promise<WebSocket>, signal: AbortSignal) {
  return new Promise<WebSocket>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    void opening.then(
      (socket) => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) socket.close()
        else resolve(socket)
      },
      (error) => {
        signal.removeEventListener('abort', abort)
        reject(error)
      },
    )
  })
}

/** 打开单条 WebSocket。每次调用均创建独立的连接和分片解码器。 */
export async function connectHarnessWebSocket({
  url,
  createSocket,
  maxReassembledBytes,
  onMessage,
  signal,
}: WebSocketTransportOptions): Promise<WebSocketTransport> {
  signal?.throwIfAborted()
  let decode: ReturnType<typeof createWebSocketMessageDecoder> | undefined =
    createWebSocketMessageDecoder(maxReassembledBytes)
  const lifetime = new AbortController()
  const opening = createSocket(url, signal)
  const socket =
    opening instanceof Promise
      ? await (signal ? awaitSocket(opening, signal) : opening)
      : opening
  if (signal?.aborted) {
    // 凭据获取可能跨越连接取消，迟到的 socket 只能由原连接关闭。
    socket.close()
    signal.throwIfAborted()
  }
  socket.binaryType = 'arraybuffer'

  return new Promise((resolve, reject) => {
    const transport: WebSocketTransport = {
      signal: lifetime.signal,
      send(text) {
        lifetime.signal.throwIfAborted()
        if (socket.readyState !== socket.OPEN) {
          const error = new Error('Harness WebSocket 未处于打开状态')
          finish(error)
          throw error
        }
        try {
          socket.send(text)
        } catch (cause) {
          const error = new Error('Harness WebSocket 发送失败', { cause })
          finish(error)
          throw error
        }
      },
      close() {
        finish(new Error('Harness WebSocket 已由客户端关闭'))
      },
    }

    function finish(reason: unknown) {
      if (lifetime.signal.aborted) return
      // 在通知上层之前移除监听器，防止重入和迟到帧重复分派。
      socket.removeEventListener('open', handleOpen)
      socket.removeEventListener('message', handleMessage)
      socket.removeEventListener('error', handleError)
      socket.removeEventListener('close', handleClose)
      signal?.removeEventListener('abort', handleAbort)
      decode = undefined
      lifetime.abort(reason)
      reject(reason)
      if (
        socket.readyState === socket.CONNECTING ||
        socket.readyState === socket.OPEN
      ) {
        socket.close()
      }
    }

    function handleOpen() {
      resolve(transport)
    }

    function handleMessage({ data }: MessageEvent<unknown>) {
      if (!decode || socket.readyState !== socket.OPEN) return
      try {
        if (typeof data !== 'string' && !(data instanceof ArrayBuffer)) {
          throw new Error('Harness WebSocket 收到不支持的帧类型')
        }
        const text = decode(data)
        if (text !== null) onMessage(text)
      } catch (cause) {
        // 丢弃坏帧会破坏后续消息的接续，统一结束当前连接。
        finish(new Error('Harness WebSocket 接收失败', { cause }))
      }
    }

    function handleError() {
      finish(new Error('Harness WebSocket 连接失败'))
    }

    function handleClose({ code }: CloseEvent) {
      finish(new Error(`Harness WebSocket 已关闭（${code}）`))
    }

    function handleAbort() {
      finish(signal?.reason)
    }

    socket.addEventListener('open', handleOpen, { once: true })
    socket.addEventListener('message', handleMessage)
    socket.addEventListener('error', handleError, { once: true })
    socket.addEventListener('close', handleClose, { once: true })
    signal?.addEventListener('abort', handleAbort, { once: true })

    // 工厂执行期间也可能取消，或返回一个已经离开 CONNECTING 的 socket。
    if (signal?.aborted) handleAbort()
    else if (socket.readyState === socket.OPEN) handleOpen()
    else if (socket.readyState !== socket.CONNECTING) handleError()
  })
}

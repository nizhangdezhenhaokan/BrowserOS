/**
 * Copyright (c) 2026 DeepSeek. MIT license, see ../../LICENSE.deepseek.
 * HTTP transport 构造提取自 DeepSeek Harness 的 mcp-client/src/transport.ts。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { CredentialResolution } from '@browseros/harness-credentials/api'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'

export type McpFetch = (url: URL, init: RequestInit) => Promise<Response>

type Method = 'initialize' | 'tools/list' | 'tools/call' | 'close'
export interface McpDispatch {
  readonly isCurrent: () => boolean
  readonly revalidate: (signal: AbortSignal) => Promise<boolean>
  readonly onSent: () => void
}

interface Operation {
  readonly method: Method
  readonly signal: AbortSignal
  readonly dispatch?: McpDispatch
  readonly pending: Set<Promise<void>>
  sent: boolean
}

export class McpRequestError extends Error {
  constructor(readonly sent: boolean) {
    super('MCP 请求未确认')
  }
}

interface Options {
  readonly endpoint: URL
  readonly fetch: McpFetch
  readonly authorize: (
    signal: AbortSignal,
  ) => Promise<CredentialResolution | null>
  readonly isAllowed: () => boolean
  readonly invalidate: () => void
}

const maxBodyBytes = 1024 * 1024
const maxInFlight = 32

/** 读取与取消同属原交换，归还前等待底层 reader 释放。 */
function ownBody(
  response: Response,
  signal: AbortSignal,
  finished: () => void,
  onLost?: () => void,
): Response {
  if (!response.body) {
    finished()
    return response
  }
  const reader = response.body.getReader()
  let bytes = 0
  let closing: Promise<void> | undefined
  const close = () => {
    if (!closing) {
      signal.removeEventListener('abort', abortBody)
      closing = reader
        .cancel()
        .catch(() => {})
        .finally(() => {
          reader.releaseLock()
          finished()
        })
    }
    return closing
  }
  const abortBody = () => {
    void close()
  }
  signal.addEventListener('abort', abortBody, { once: true })
  if (signal.aborted) abortBody()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted()
        const chunk = await reader.read()
        signal.throwIfAborted()
        if (chunk.done) {
          controller.close()
          await close()
          onLost?.()
          return
        }
        bytes += chunk.value.byteLength
        if (bytes > maxBodyBytes) throw new Error('MCP HTTP 响应过大')
        controller.enqueue(chunk.value)
      } catch {
        controller.error(new Error('MCP HTTP 响应未完成'))
        await close()
        if (!signal.aborted) onLost?.()
      }
    },
    cancel: close,
  })
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

/** SDK 管理 JSON-RPC；本地拥有物理请求、读取器及单次取消。 */
export function createStreamableHttp(options: Options) {
  const lifetime = new AbortController()
  const active = new AsyncLocalStorage<Operation>()
  const pending = new Set<Promise<void>>()
  let credentialRevision: string | undefined
  let session: string | undefined
  let watching = false
  let closed: Promise<void> | undefined

  function classify(init: RequestInit) {
    const { method } = init
    if (method === 'GET') {
      if (
        watching ||
        lifetime.signal.aborted ||
        new Headers(init.headers).has('last-event-id')
      )
        throw new Error('MCP 通知流越界')
      watching = true
      return { operation: undefined, requestMethod: undefined, cleanup: false }
    }

    const operation = active.getStore()
    if (!operation || operation.signal.aborted)
      throw new Error('MCP 操作已退出')
    if (method === 'DELETE' && operation.method === 'close')
      return { operation, requestMethod: undefined, cleanup: true }
    const requestMethod =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as { method?: string }).method
        : undefined
    const initialized =
      operation.method === 'initialize' &&
      requestMethod === 'notifications/initialized'
    if (
      method !== 'POST' ||
      (!initialized && requestMethod !== operation.method) ||
      operation.sent
    )
      throw new Error('MCP 操作方法不匹配')
    return { operation, requestMethod, cleanup: false }
  }

  async function authorize(
    signal: AbortSignal,
    dispatch: McpDispatch | undefined,
  ) {
    signal.throwIfAborted()
    if (!options.isAllowed()) throw new Error('MCP 授权已失效')
    const material = await options.authorize(signal)
    if (!material?.isCurrent()) throw new Error('MCP 凭据不可用')
    if (dispatch && !(await dispatch.revalidate(signal)))
      throw new Error('MCP 派发复核失败')
    signal.throwIfAborted()
    if (!material.isCurrent() || !options.isAllowed())
      throw new Error('MCP 凭据不可用')
    if (
      credentialRevision !== undefined &&
      credentialRevision !== material.revision
    ) {
      options.invalidate()
      throw new Error('MCP 凭据版本已变化')
    }
    credentialRevision = material.revision
    return material
  }

  async function checkSession(
    response: Response,
    requestMethod: string | undefined,
    cleanup: boolean,
  ) {
    const nextSession = response.headers.get('mcp-session-id')
    if (
      (!cleanup &&
        (response.status === 401 ||
          response.status === 403 ||
          (response.status === 404 && session !== undefined))) ||
      (nextSession !== null &&
        (nextSession.length > 256 ||
          (requestMethod === 'initialize'
            ? !response.ok
            : nextSession !== session)))
    ) {
      await response.body?.cancel().catch(() => {})
      options.invalidate()
      throw new Error('MCP 会话已失效')
    }
    if (requestMethod === 'initialize' && nextSession !== null)
      session = nextSession
  }

  const httpFetch: typeof fetch = (async (input: URL, init: RequestInit) => {
    if (input.href !== options.endpoint.href || pending.size >= maxInFlight)
      throw new Error('MCP HTTP 目标或并发越界')
    const { operation, requestMethod, cleanup } = classify(init)
    const signal = AbortSignal.any([
      ...(init.signal ? [init.signal] : []),
      ...(operation ? [operation.signal] : []),
      ...(cleanup ? [] : [lifetime.signal]),
    ])
    const io = Promise.withResolvers<void>()
    pending.add(io.promise)
    operation?.pending.add(io.promise)
    const finished = () => {
      pending.delete(io.promise)
      operation?.pending.delete(io.promise)
      io.resolve()
    }
    try {
      const material = await authorize(signal, operation?.dispatch)
      signal.throwIfAborted()
      if (
        !material.isCurrent() ||
        !options.isAllowed() ||
        material.revision !== credentialRevision ||
        operation?.sent ||
        operation?.dispatch?.isCurrent() === false
      )
        throw new Error('MCP 凭据已失效')
      const headers = new Headers(init.headers)
      headers.set('authorization', `Bearer ${material.key}`)
      if (requestMethod === 'tools/call' && operation) operation.sent = true
      let request: Promise<Response>
      try {
        request = options.fetch(new URL(options.endpoint.href), {
          ...init,
          headers,
          signal,
          redirect: 'error',
          credentials: 'omit',
        })
      } finally {
        if (operation?.sent) operation.dispatch?.onSent()
      }
      const response = await request
      await checkSession(response, requestMethod, cleanup)
      const watchingStream =
        init.method === 'GET' &&
        response.ok &&
        response.headers.get('content-type')?.includes('text/event-stream')
      return ownBody(
        response,
        signal,
        finished,
        watchingStream ? options.invalidate : undefined,
      )
    } catch {
      finished()
      throw new Error('MCP HTTP 交换失败')
    }
  }) as typeof fetch

  class TransportWithInvalidation extends StreamableHTTPClientTransport {
    override async start() {
      const received = this.onmessage
      this.onmessage = (message) => {
        if (
          'method' in message &&
          !('id' in message) &&
          message.method === 'notifications/tools/list_changed'
        )
          options.invalidate()
        received?.(message)
      }
      await super.start()
    }
  }

  const transport = new TransportWithInvalidation(options.endpoint, {
    fetch: httpFetch,
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  })

  async function run<T>(
    method: Method,
    signal: AbortSignal,
    work: (signal: AbortSignal) => Promise<T>,
    dispatch?: McpDispatch,
  ): Promise<T> {
    const controller = new AbortController()
    const operation: Operation = {
      method,
      signal: AbortSignal.any([
        signal,
        controller.signal,
        ...(method === 'close' ? [] : [lifetime.signal]),
      ]),
      pending: new Set(),
      sent: false,
      ...(dispatch ? { dispatch } : {}),
    }
    try {
      operation.signal.throwIfAborted()
      return await active.run(operation, () => work(operation.signal))
    } catch {
      throw new McpRequestError(operation.sent)
    } finally {
      controller.abort()
      await Promise.all(operation.pending)
    }
  }

  return {
    // SDK 的可选回调声明兼容 Transport 运行时契约。
    transport: transport as Transport,
    run,
    stop() {
      lifetime.abort()
      if (!closed) {
        closed = (async () => {
          await Promise.all(pending)
          try {
            if (session && options.isAllowed())
              await run('close', AbortSignal.timeout(1500), () =>
                transport.terminateSession(),
              )
          } catch {
            // 本地已关闭原 I/O，远端未确认释放时不重发。
          } finally {
            await transport.close()
          }
        })()
      }
      return closed
    },
  }
}

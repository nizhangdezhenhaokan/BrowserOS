import type {
  HarnessClientNotificationMethod,
  HarnessRequestMethod,
  HarnessRequestParams,
  HarnessRequestResult,
  HarnessServerNotification,
} from '@browseros/harness-protocol/app/methods'
import {
  HarnessClientNotificationSchema,
  HarnessRequestSchema,
  HarnessServerNotificationSchema,
  HarnessSuccessResponseSchemas,
} from '@browseros/harness-protocol/app/schema'
import type { JsonRpcError } from '@browseros/harness-protocol/rpc/errors'
import type { JsonRpcResponse } from '@browseros/harness-protocol/rpc/messages'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import type { JsonRpcId } from '@browseros/harness-protocol/rpc/types'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import type { WebSocketTransport } from '../transports/websocket'

/** 保留服务端返回的数字码、消息和结构化详情。 */
export class JsonRpcResponseError extends Error {
  readonly code: number
  readonly data: JsonRpcError['data']

  constructor({ code, message, data }: JsonRpcError) {
    super(message)
    this.name = 'JsonRpcResponseError'
    this.code = code
    this.data = data
  }
}

interface RequestOptions<M extends HarnessRequestMethod> {
  /** 仅取消当前 RPC 的本地等待。 */
  readonly signal?: AbortSignal
  /** 在分派成功响应时同步确认状态，例如安装新订阅绑定。 */
  readonly onResult?: (result: HarnessRequestResult<M>) => void
}

interface PendingRequest {
  receive(response: JsonRpcResponse): void
  reject(reason: unknown): void
}

/** 每条连接持有独立等待表。清理逻辑改编自 DeepSeek SDK，见 LICENSE.deepseek。 */
export function createRpcRequests(
  transport: Pick<WebSocketTransport, 'send' | 'signal'>,
) {
  const pending = new Map<JsonRpcId, PendingRequest>()
  let nextId = 0

  function failPending() {
    const waiters = [...pending.values()]
    pending.clear()
    for (const waiter of waiters) waiter.reject(transport.signal.reason)
  }

  if (!transport.signal.aborted) {
    transport.signal.addEventListener('abort', failPending, { once: true })
  }

  async function request<M extends HarnessRequestMethod>(
    method: M,
    params: NoInfer<HarnessRequestParams<M>>,
    { signal, onResult }: RequestOptions<NoInfer<M>> = {},
  ): Promise<HarnessRequestResult<M>> {
    transport.signal.throwIfAborted()
    signal?.throwIfAborted()
    const id = ++nextId
    const message = HarnessRequestSchema.parse({
      jsonrpc: JSON_RPC_VERSION,
      id,
      method,
      ...(params === undefined ? {} : { params }),
    })

    return new Promise((resolve, reject) => {
      function detach() {
        pending.delete(id)
        signal?.removeEventListener('abort', onAbort)
      }

      function fail(reason: unknown) {
        detach()
        reject(reason)
      }

      function onAbort() {
        fail(signal?.reason)
      }

      signal?.addEventListener('abort', onAbort, { once: true })
      // 先登记等待者，再发送，以便处理立即到达的响应或断线。
      pending.set(id, {
        reject: fail,
        receive(response) {
          if (response.error) {
            fail(new JsonRpcResponseError(response.error))
            return
          }
          const parsed =
            HarnessSuccessResponseSchemas[method].safeParse(response)
          if (!parsed.success) {
            // 外层传输会因此关闭，其生命周期信号负责排空等待表。
            throw new Error(`Harness RPC 响应不符合 ${method} 契约`, {
              cause: parsed.error,
            })
          }
          detach()
          // Schema 按原方法取出，查表后的联合类型在这里恢复为该方法的结果类型。
          const result = parsed.data.result as HarnessRequestResult<M>
          try {
            onResult?.(result)
            resolve(result)
          } catch (reason) {
            reject(reason)
            throw reason
          }
        },
      })
      try {
        transport.send(JSON.stringify(message))
      } catch (reason) {
        fail(reason)
      }
    })
  }

  function notify(method: HarnessClientNotificationMethod) {
    transport.signal.throwIfAborted()
    const message = HarnessClientNotificationSchema.parse({
      jsonrpc: JSON_RPC_VERSION,
      method,
    })
    transport.send(JSON.stringify(message))
  }

  /** 分派响应并返回已验证的通知。协议错误由 WebSocket 回调传回传输层。 */
  function receive(text: string): HarnessServerNotification | undefined {
    if (transport.signal.aborted) return
    const parsed = parseJsonRpcMessage(text)
    if (!parsed.success) {
      throw new Error('Harness RPC 收到无效消息', { cause: parsed.error })
    }
    const message = parsed.data
    if (message.method !== undefined) {
      return HarnessServerNotificationSchema.parse(message)
    }
    if (message.id === null) {
      throw new JsonRpcResponseError(message.error)
    }
    // 已取消或已完成的请求可能仍有迟到响应。
    pending.get(message.id)?.receive(message)
  }

  return { request, notify, receive }
}

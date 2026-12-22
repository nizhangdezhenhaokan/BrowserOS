import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type {
  HarnessRequestMethod,
  HarnessRequestParams,
} from '@browseros/harness-protocol/app/methods'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import { createWebSocketMessageDecoder } from '@browseros/harness-protocol/rpc/websocket-framing'
import {
  createHarnessClient,
  JsonRpcResponseError,
} from '../../../client/src/client'

export const origin = 'http://127.0.0.1:8080'

/** 仅用于顺序请求的私有握手、取票与健康探针。 */
export function privateCalls(host: { input: Writable; output: Readable }) {
  const lines = createInterface({ input: host.output, crlfDelay: Infinity })
  const responses = lines[Symbol.asyncIterator]()
  async function rpc(
    method: string,
    params: object,
    id: string = crypto.randomUUID(),
  ) {
    host.input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
    )
    const line = await responses.next()
    assert(!line.done)
    const response = JSON.parse(line.value)
    assert.equal(response.id, id)
    return response
  }
  return { lines, rpc, nextFrame: () => responses.next() }
}

/** 正式 Client 管理 RPC，测试工厂只注入身份、记录帧和模拟分片断线。 */
export function connectWire(
  url: URL,
  credential: string | Record<string, string>,
) {
  // DOM 类型没有 Bun 原生客户端的握手字头重载。
  const BunWebSocket = WebSocket as unknown as new (
    url: URL,
    options: Bun.WebSocketOptions,
  ) => WebSocket
  const sizes: number[] = []
  let cutNextBinary = false
  const frames: JsonRpcMessage[] = []
  let socket: WebSocket | undefined
  let closed = Promise.resolve()
  const client = createHarnessClient({
    url,
    maxReassembledBytes: 1024 * 1024,
    clientInfo: { name: 'sqlite-wire-test', version: '1' },
    createSocket(target) {
      const current = new BunWebSocket(new URL(target), {
        headers:
          typeof credential === 'string'
            ? { origin, authorization: credential }
            : credential,
      })
      socket = current
      const decode = createWebSocketMessageDecoder(1024 * 1024)
      current.addEventListener('message', ({ data }) => {
        sizes.push(
          typeof data === 'string'
            ? new TextEncoder().encode(data).length
            : data.byteLength,
        )
        if (current.readyState !== WebSocket.OPEN) return
        if (cutNextBinary && typeof data !== 'string') {
          cutNextBinary = false
          current.close()
          return
        }
        const text = decode(data)
        if (text === null) return
        const parsed = parseJsonRpcMessage(text)
        if (!parsed.success) throw new Error('收到无效 JSON-RPC')
        frames.push(parsed.data)
      })
      closed = new Promise<void>((resolve) =>
        current.addEventListener('close', () => resolve(), { once: true }),
      )
      return current
    },
  })
  async function waitFor<T>(read: () => T | undefined) {
    const deadline = AbortSignal.timeout(3_000)
    while (true) {
      const value = read()
      if (value !== undefined) return value
      deadline.throwIfAborted()
      await Bun.sleep(5)
    }
  }
  async function call<M extends Exclude<HarnessRequestMethod, 'initialize'>>(
    method: M,
    params: NoInfer<HarnessRequestParams<M>>,
  ) {
    try {
      await client.request(method, params)
    } catch (error) {
      if (error instanceof JsonRpcResponseError) return { error }
      throw error
    }
    throw new Error(`预期 ${method} 返回 RPC 错误`)
  }
  return {
    frames,
    sizes,
    cutNextFragment: () => {
      cutNextBinary = true
    },
    client,
    call,
    result: client.request,
    initialize: client.connect,
    waitFor,
    disconnect: () => {
      socket?.close()
      return closed
    },
    close: () => {
      client.close()
      return closed
    },
    get closed() {
      return closed
    },
  }
}

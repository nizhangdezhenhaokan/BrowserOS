import type { Readable, Writable } from 'node:stream'
import type {
  HostControlPlane,
  HostControlPlaneContext,
} from '@browseros/harness-boot/lifecycle/host-runtime'
import {
  HEALTH_PING_METHOD,
  HealthPingRequestSchema,
  type HealthPingSuccessResponse,
} from '@browseros/harness-protocol/app/health'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_MAX_FRAME_BYTES,
  HOST_IPC_VERSION,
  HostIpcHandshakeRequestSchema,
  type HostIpcHandshakeResponse,
  type HostIpcLaunchIdentity,
} from '@browseros/harness-protocol/native/host-ipc'
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JsonlFramer } from '@browseros/harness-protocol/rpc/jsonl-framing'
import type {
  JsonRpcErrorResponse,
  JsonRpcResponse,
} from '@browseros/harness-protocol/rpc/messages'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import type { JsonRpcId } from '@browseros/harness-protocol/rpc/types'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

/** 从 DeepSeek flush 提取写完成回调，等待单帧并限制阻塞时间。 */
function writeFrame(
  output: Writable,
  message: JsonRpcResponse,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
  const line = `${JSON.stringify(message)}\n`
  if (Buffer.byteLength(line) - 1 > HOST_IPC_MAX_FRAME_BYTES)
    throw new Error('JSONL response exceeds byte limit')
  signal.throwIfAborted()
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const abort = () => reject(signal.reason)
  const onError = (error: Error) => reject(error)
  const deadline = setTimeout(
    () => reject(new Error('Native stdio write timed out')),
    timeoutMs,
  )
  signal.addEventListener('abort', abort, { once: true })
  output.once('error', onError)
  try {
    output.write(line, (error) => {
      // Writable 会在失败回调之后发出 error。
      if (!error) resolve()
    })
  } catch (error) {
    reject(error)
  }
  return promise.finally(() => {
    clearTimeout(deadline)
    signal.removeEventListener('abort', abort)
    output.off('error', onError)
  })
}

function rpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
): JsonRpcErrorResponse {
  return { jsonrpc: JSON_RPC_VERSION, id, error: { code, message } }
}

/** 固定私有入口，逐帧处理并等待写完，至多持有一条待完成响应。 */
export function createNativeStdio(
  identity: HostIpcLaunchIdentity & { hostEpoch: string },
  input: Readable,
  output: Writable,
  writeTimeoutMs = 2_000,
) {
  let context: HostControlPlaneContext | undefined
  let running: Promise<void> | undefined
  let handshaken = false
  const stopping = new AbortController()
  const framer = new JsonlFramer(HOST_IPC_MAX_FRAME_BYTES)
  const { INVALID_REQUEST, INVALID_PARAMS, METHOD_NOT_FOUND } =
    JSON_RPC_ERROR_CODES

  function dispatch(line: string): JsonRpcResponse {
    const parsed = parseJsonRpcMessage(line)
    if (!parsed.success)
      return { jsonrpc: JSON_RPC_VERSION, id: parsed.id, error: parsed.error }
    const request = parsed.data
    if (!('method' in request) || !('id' in request))
      return rpcError(null, INVALID_REQUEST, 'Expected a request')
    const { id, method } = request
    if (!context?.getServices())
      return rpcError(id, INVALID_REQUEST, 'Host is not ready')
    if (!handshaken) {
      if (method !== HOST_IPC_HANDSHAKE_METHOD)
        return rpcError(id, INVALID_REQUEST, 'Native handshake required')
      const handshake = HostIpcHandshakeRequestSchema.safeParse(request)
      if (
        !handshake.success ||
        handshake.data.params.ipcVersion !== HOST_IPC_VERSION ||
        handshake.data.params.browserEpoch !== identity.browserEpoch ||
        handshake.data.params.launchId !== identity.launchId
      )
        return rpcError(
          id,
          INVALID_PARAMS,
          'Native launch identity or IPC version mismatch',
        )
      handshaken = true
      return {
        jsonrpc: JSON_RPC_VERSION,
        id,
        result: {
          ...identity,
          ipcVersion: HOST_IPC_VERSION,
          capabilities: {
            methods: [HEALTH_PING_METHOD],
            maxFrameBytes: HOST_IPC_MAX_FRAME_BYTES,
          },
        },
      } satisfies HostIpcHandshakeResponse
    }
    if (method !== HEALTH_PING_METHOD)
      return rpcError(id, METHOD_NOT_FOUND, 'Method not found')
    if (!HealthPingRequestSchema.safeParse(request).success)
      return rpcError(
        id,
        INVALID_PARAMS,
        'health/ping does not take parameters',
      )
    return {
      jsonrpc: JSON_RPC_VERSION,
      id,
      result: { status: 'ok', hostEpoch: identity.hostEpoch },
    } satisfies HealthPingSuccessResponse
  }

  async function serve() {
    try {
      // 外部 shutdown 也能解除输入等待，EOF 则正常处理此前完整的帧。
      for await (const chunk of input) {
        stopping.signal.throwIfAborted()
        if (!(chunk instanceof Uint8Array))
          throw new Error('Native stdio expects bytes')
        for (const line of framer.push(chunk)) {
          await writeFrame(
            output,
            dispatch(line),
            stopping.signal,
            writeTimeoutMs,
          )
        }
      }
      framer.finish()
    } catch (error) {
      // 失败后取消未完成的底层 I/O，随后让 Boot 释放 SQLite。
      output.destroy()
      throw error
    }
  }

  const controlPlane: HostControlPlane = {
    async start(value) {
      context = value
    },
    async close() {
      stopping.abort()
      input.destroy()
      await running?.catch(() => {})
    },
  }
  return { controlPlane, run: () => (running ??= serve()) }
}

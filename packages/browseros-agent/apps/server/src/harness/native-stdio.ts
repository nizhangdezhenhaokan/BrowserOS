import type { Readable, Writable } from 'node:stream'
import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import type {
  HostControlPlane,
  HostControlPlaneContext,
} from '@browseros/harness-boot/lifecycle/host-runtime'
import type { BrowserServiceOptions } from '@browseros/harness-browser/api'
import {
  HEALTH_PING_METHOD,
  HealthPingRequestSchema,
  type HealthPingSuccessResponse,
} from '@browseros/harness-protocol/app/health'
import {
  NATIVE_BROWSER_ENTERED,
  NATIVE_BROWSER_GATEWAY,
  NATIVE_BROWSER_GRANT,
  NATIVE_BROWSER_REVOKE,
  type NativeBrowserGrant,
  NativeBrowserGrantReceiptSchema,
  NativeBrowserGrantSchema,
  NativeBrowserInvocationSchema,
  NativeBrowserRevokeSchema,
} from '@browseros/harness-protocol/native/browser-gateway'
import {
  NATIVE_CLIENT_CONNECT,
  NATIVE_CLIENT_CONNECTION,
  type NativeClientConnection,
  NativeClientConnectParamsSchema,
} from '@browseros/harness-protocol/native/client-connection'
import {
  HOST_IPC_HANDSHAKE_METHOD,
  HOST_IPC_MAX_FRAME_BYTES,
  HOST_IPC_VERSION,
  HostIpcHandshakeRequestSchema,
  type HostIpcHandshakeResponse,
  type HostIpcLaunchIdentity,
} from '@browseros/harness-protocol/native/host-ipc'
import { sameNativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import {
  NATIVE_WORKSPACE_GRANT,
  NATIVE_WORKSPACE_GRANT_CAPABILITY,
  NATIVE_WORKSPACE_REVOKE,
  NativeWorkspaceGrantSchema,
  NativeWorkspaceRevokeSchema,
} from '@browseros/harness-protocol/native/workspace-grant'
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JsonlFramer } from '@browseros/harness-protocol/rpc/jsonl-framing'
import type {
  JsonRpcErrorResponse,
  JsonRpcMessage,
  JsonRpcRequest,
  JsonRpcResponse,
} from '@browseros/harness-protocol/rpc/messages'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import type { JsonRpcId } from '@browseros/harness-protocol/rpc/types'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createNativeBrowserBackend } from './native-browser-backend'
import { createNativeRpc } from './native-rpc'
import type { NativeWorkspace } from './native-workspace'

export type NativeBrowserGrantObserver = (
  grant: NativeBrowserGrant,
  services: NonNullable<ReturnType<HostControlPlaneContext['getServices']>>,
) => void

export interface NativeBrowserGatewayOptions {
  readonly scopes: BrowserServiceOptions['scopes']
  readonly onGrant?: NativeBrowserGrantObserver
}

/** 从 DeepSeek flush 提取写完成回调，等待单帧并限制阻塞时间。 */
function writeFrame(
  output: Writable,
  line: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<void> {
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
  browser?: NativeBrowserGatewayOptions & {
    bootstrap: CoreBootstrapOptions
  },
  issueClientTicket?: (extensionId: string) => NativeClientConnection | null,
  workspace?: NativeWorkspace,
  onClientNegotiated?: (signal: AbortSignal) => void,
) {
  const principal = identity.profileBinding
  if (browser && !principal)
    throw new Error('Native Browser Gateway requires a launch profile binding')
  let context: HostControlPlaneContext | undefined
  let running: Promise<void> | undefined
  let handshaken = false
  let negotiated = false
  let clientNegotiated = false
  let workspaceNegotiated = false
  const stopping = new AbortController()
  const framer = new JsonlFramer(HOST_IPC_MAX_FRAME_BYTES)
  const { INVALID_REQUEST, INVALID_PARAMS, METHOD_NOT_FOUND } =
    JSON_RPC_ERROR_CODES
  let writer = Promise.resolve()
  let queued = 0

  // 请求、回执、取消共用原异步 stdout 单写入者。
  function send(message: JsonRpcMessage) {
    stopping.signal.throwIfAborted()
    const line = `${JSON.stringify(message)}\n`
    if (Buffer.byteLength(line) - 1 > HOST_IPC_MAX_FRAME_BYTES || queued >= 8)
      throw new Error('Native stdio write limit exceeded')
    queued += 1
    const task = writer.then(() =>
      writeFrame(output, line, stopping.signal, writeTimeoutMs),
    )
    writer = task
      .catch((error) => {
        stopping.abort(error)
        input.destroy()
      })
      .finally(() => {
        queued -= 1
      })
    return task
  }

  const rpc = createNativeRpc(send)
  const gateway =
    browser &&
    principal &&
    createNativeBrowserBackend(
      browser.bootstrap,
      rpc,
      browser.scopes,
      principal,
    )

  function receiveGateway(
    message: JsonRpcMessage,
    services: Parameters<NativeBrowserGrantObserver>[1],
  ): boolean {
    if (!negotiated || !gateway) return false
    if (message.method === undefined) {
      rpc.receive(message)
      return true
    }
    if (message.id !== undefined) return false
    switch (message.method) {
      case NATIVE_BROWSER_GRANT: {
        const grant = NativeBrowserGrantSchema.parse(message.params)
        if (gateway.grant(grant)) browser?.onGrant?.(grant, services)
        return true
      }
      case NATIVE_BROWSER_REVOKE:
        gateway.revoke(NativeBrowserRevokeSchema.parse(message.params).grantId)
        return true
      case NATIVE_BROWSER_ENTERED:
        rpc.enter(NativeBrowserInvocationSchema.parse(message.params))
        return true
      default:
        throw new Error('Unknown Native Browser notification')
    }
  }

  function handshakeReply(request: JsonRpcRequest): JsonRpcResponse {
    const { id, method } = request
    if (method !== HOST_IPC_HANDSHAKE_METHOD)
      return rpcError(id, INVALID_REQUEST, 'Native handshake required')
    const handshake = HostIpcHandshakeRequestSchema.safeParse(request)
    if (
      !handshake.success ||
      handshake.data.params.ipcVersion !== HOST_IPC_VERSION ||
      handshake.data.params.browserEpoch !== identity.browserEpoch ||
      handshake.data.params.launchId !== identity.launchId ||
      !sameNativeProfileBinding(principal, handshake.data.params.profileBinding)
    )
      return rpcError(
        id,
        INVALID_PARAMS,
        'Native launch identity or IPC version mismatch',
      )
    handshaken = true
    negotiated =
      !!gateway &&
      handshake.data.params.browserGateway === NATIVE_BROWSER_GATEWAY
    clientNegotiated =
      !!principal &&
      !!issueClientTicket &&
      handshake.data.params.clientConnection === NATIVE_CLIENT_CONNECTION
    workspaceNegotiated =
      !!principal &&
      !!workspace &&
      handshake.data.params.workspaceGrant === NATIVE_WORKSPACE_GRANT_CAPABILITY
    return {
      jsonrpc: JSON_RPC_VERSION,
      id,
      result: {
        ...identity,
        ipcVersion: HOST_IPC_VERSION,
        capabilities: {
          methods: [HEALTH_PING_METHOD],
          maxFrameBytes: HOST_IPC_MAX_FRAME_BYTES,
          ...(negotiated ? { browserGateway: NATIVE_BROWSER_GATEWAY } : {}),
          ...(clientNegotiated
            ? { clientConnection: NATIVE_CLIENT_CONNECTION }
            : {}),
          ...(workspaceNegotiated
            ? { workspaceGrant: NATIVE_WORKSPACE_GRANT_CAPABILITY }
            : {}),
        },
      },
    } satisfies HostIpcHandshakeResponse
  }

  async function workspaceReply(
    request: JsonRpcRequest,
  ): Promise<JsonRpcResponse> {
    const { id, method, params } = request
    if (!workspaceNegotiated || !workspace)
      return rpcError(id, METHOD_NOT_FOUND, 'Method not found')
    const parsed =
      method === NATIVE_WORKSPACE_GRANT
        ? NativeWorkspaceGrantSchema.safeParse(params)
        : NativeWorkspaceRevokeSchema.safeParse(params)
    if (!parsed.success)
      return rpcError(id, INVALID_PARAMS, 'Invalid Native workspace request')
    const result =
      'revision' in parsed.data
        ? await workspace.install(parsed.data)
        : workspace.revoke(parsed.data)
    return result
      ? { jsonrpc: JSON_RPC_VERSION, id, result }
      : rpcError(id, INVALID_REQUEST, 'Native workspace grant unavailable')
  }

  function browserGrantReply(request: JsonRpcRequest): JsonRpcResponse {
    const { id, params } = request
    if (!negotiated || !gateway)
      return rpcError(id, METHOD_NOT_FOUND, 'Method not found')
    const grant = NativeBrowserGrantSchema.safeParse(params)
    if (!grant.success || id !== `browser:grant:${grant.data.grantId}`)
      return rpcError(id, INVALID_PARAMS, 'Invalid Native Tab grant request')
    const result = NativeBrowserGrantReceiptSchema.parse({
      hostEpoch: identity.hostEpoch,
      grantId: grant.data.grantId,
      expiresAt: grant.data.expiresAt,
    })
    try {
      // 签名扩展只登记授予。原探针的观察者继续走通知分支。
      if (gateway.grant(grant.data))
        return { jsonrpc: JSON_RPC_VERSION, id, result }
    } catch {
      return rpcError(id, INVALID_PARAMS, 'Invalid Native Tab grant')
    }
    return rpcError(id, INVALID_REQUEST, 'Native Tab grant expired')
  }

  async function dispatch(line: string): Promise<JsonRpcResponse | undefined> {
    const parsed = parseJsonRpcMessage(line)
    if (!parsed.success)
      return { jsonrpc: JSON_RPC_VERSION, id: parsed.id, error: parsed.error }
    const request = parsed.data
    const services = context?.getServices()
    if (services && receiveGateway(request, services)) return
    if (request.method === undefined || request.id === undefined)
      return rpcError(null, INVALID_REQUEST, 'Expected a request')
    const { id, method } = request
    if (!services) return rpcError(id, INVALID_REQUEST, 'Host is not ready')
    if (!handshaken) return handshakeReply(request)
    if (method === NATIVE_BROWSER_GRANT) return browserGrantReply(request)
    if (method === NATIVE_WORKSPACE_GRANT || method === NATIVE_WORKSPACE_REVOKE)
      return workspaceReply(request)
    if (
      method === NATIVE_CLIENT_CONNECT &&
      clientNegotiated &&
      issueClientTicket
    ) {
      const params = NativeClientConnectParamsSchema.safeParse(request.params)
      if (!params.success)
        return rpcError(id, INVALID_PARAMS, 'Invalid Native Client request')
      const result = issueClientTicket(params.data.extensionId)
      if (!result)
        return rpcError(
          id,
          INVALID_REQUEST,
          'Native Client connection unavailable',
        )
      return { jsonrpc: JSON_RPC_VERSION, id, result }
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
    // EOF 可能发生在目录登记尚未返回时，先封闭该代授予。
    if (workspace) input.once('end', workspace.close)
    try {
      // 外部 shutdown 也能解除输入等待，EOF 则正常处理此前完整的帧。
      for await (const chunk of input) {
        stopping.signal.throwIfAborted()
        if (!(chunk instanceof Uint8Array))
          throw new Error('Native stdio expects bytes')
        for (const line of framer.push(chunk)) {
          const negotiating = !handshaken
          const response = await dispatch(line)
          if (response) await send(response)
          // 成功写出本代握手后才允许可选发现。远端响应不会阻塞管道或取票。
          if (
            negotiating &&
            clientNegotiated &&
            !input.readableEnded &&
            !input.destroyed
          )
            onClientNegotiated?.(stopping.signal)
        }
      }
      stopping.signal.throwIfAborted()
      framer.finish()
    } catch (error) {
      // 失败后取消未完成的底层 I/O，随后让 Boot 释放 SQLite。
      output.destroy()
      throw error
    } finally {
      stopping.abort(new Error('Native stdio closed'))
      rpc.close(stopping.signal.reason)
      gateway?.close()
      if (workspace) {
        input.off('end', workspace.close)
        workspace.close()
      }
    }
  }

  const controlPlane: HostControlPlane = {
    async start(value) {
      context = value
    },
    async close() {
      workspace?.close()
      stopping.abort()
      input.destroy()
      await running?.catch(() => {})
    },
  }
  return {
    controlPlane,
    browser: gateway?.options,
    readBrowserTab: (grantId: string) =>
      negotiated &&
      principal &&
      !stopping.signal.aborted &&
      !input.readableEnded &&
      !input.destroyed
        ? (gateway?.resolveTab(principal, grantId) ?? null)
        : null,
    // 可信进程内入口也借用 Boot 的就绪检查。
    getFacade: () =>
      stopping.signal.aborted || input.readableEnded || input.destroyed
        ? null
        : (context?.getServices()?.facade ?? null),
    run: () => (running ??= serve()),
  }
}

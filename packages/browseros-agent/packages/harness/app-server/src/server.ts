import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessCapabilities,
  TransportCapabilities,
} from '@browseros/harness-protocol/app/capabilities'
import {
  INITIALIZE_METHOD,
  InitializedNotificationSchema,
  InitializeRequestSchema,
  type InitializeResult,
  InitializeResultSchema,
  type InitializeSession,
  InitializeSessionSchema,
} from '@browseros/harness-protocol/app/initialize'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
  type JsonRpcError,
} from '@browseros/harness-protocol/rpc/errors'
import type {
  JsonRpcMessage,
  JsonRpcRequest,
} from '@browseros/harness-protocol/rpc/messages'
import { parseJsonRpcMessage } from '@browseros/harness-protocol/rpc/schema'
import type { JsonRpcId } from '@browseros/harness-protocol/rpc/types'
import {
  HARNESS_PROTOCOL_VERSION,
  JSON_RPC_VERSION,
} from '@browseros/harness-protocol/rpc/version'
import {
  type AppRuntime,
  type BrowserTurnControl,
  dispatchRequest,
  type ReplaceRevokedResponse,
  type WorkspaceReadControl,
} from './rpc/dispatch-request'
import { createThreadSubscriptions } from './subscriptions/thread-subscriptions'
import { createWorkspaceGrantSubscription } from './subscriptions/workspace-grant-subscription'

/** 每连接分别给取消和审批留一个名额，传输写队列计入相同的占用。 */
export const RESERVED_CONTROL_REQUESTS = 2

export interface HarnessAppServerOptions {
  readonly runtime: AppRuntime
  readonly hostEpoch: string
  readonly serverInfo: InitializeResult['serverInfo']
  /** Host 从当前 Core 注册表传入已校验的描述。 */
  readonly drivers: readonly HarnessCapabilities['drivers'][number][]
  readonly maxPendingRequests: number
}

export interface HarnessAppPeer {
  /** Host 提供已认证身份，以及有界、有序的发送入口。 */
  readonly session: InitializeSession
  readonly transport: TransportCapabilities
  readonly send: (
    message: JsonRpcMessage,
    replaceRevoked?: ReplaceRevokedResponse,
  ) => boolean | Promise<boolean>
  readonly close: () => void
  /** 仅本条已兑换签名扩展票的产品连接具有固定读取入口。 */
  readonly workspaceRead?: WorkspaceReadControl
  readonly browserTurn?: BrowserTurnControl
}

export interface HarnessAppConnection {
  readonly receive: (text: string) => Promise<void>
  /** 释放连接所有权，等待已进入的 RPC 和订阅退出。 */
  readonly disconnect: () => Promise<void>
}

export function createHarnessAppServer(options: HarnessAppServerOptions) {
  if (
    !Number.isSafeInteger(options.maxPendingRequests) ||
    options.maxPendingRequests < 1
  )
    throw new Error('RPC 容量必须是正安全整数')
  const connections = new Map<HarnessAppConnection, () => Promise<void>>()
  let closing: Promise<void> | undefined

  function connect(peer: HarnessAppPeer): HarnessAppConnection {
    if (closing) throw new Error('App Server 已关闭')
    const session = Object.freeze(InitializeSessionSchema.parse(peer.session))
    const initialization = InitializeResultSchema.parse({
      protocolVersion: HARNESS_PROTOCOL_VERSION,
      eventSchemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
      hostEpoch: options.hostEpoch,
      serverInfo: options.serverInfo,
      session,
      capabilities: { drivers: options.drivers, transport: peer.transport },
    })
    const caller: Extract<CallerContext, { type: 'connection' }> =
      Object.freeze({
        type: 'connection',
        hostEpoch: initialization.hostEpoch,
        session,
      })
    let phase: 'new' | 'awaiting-confirmation' | 'ready' | 'closed' = 'new'
    const inFlight = new Map<JsonRpcId, Promise<void>>()
    const pending = { ordinary: 0, interrupt: 0, approval: 0 }
    const lifetime = new AbortController()
    const workspaceGrant = createWorkspaceGrantSubscription({
      signal: lifetime.signal,
      send,
    })
    const observeGrant = peer.workspaceRead?.watchGrantChanges
    const openWorkspaceThreadEvents = peer.workspaceRead?.openThreadEvents
    const subscriptionLimit =
      initialization.capabilities.transport.maxSubscriptionsPerConnection
    const subscriptions = createThreadSubscriptions({
      caller,
      signal: lifetime.signal,
      limit: () => {
        const remaining = subscriptionLimit - Number(workspaceGrant.occupied)
        // 签名工作区连接最多跟踪一条线程，先跟踪时仍为授予监听留位。
        return openWorkspaceThreadEvents ? Math.min(1, remaining) : remaining
      },
      open: openWorkspaceThreadEvents
        ? (_caller, params, readOptions) =>
            openWorkspaceThreadEvents(params, readOptions)
        : options.runtime.openThreadEvents.bind(options.runtime),
      send,
      failConnection() {
        void terminate()
      },
    })
    let disconnected: Promise<void> | undefined

    function disconnect() {
      if (disconnected) return disconnected
      phase = 'closed'
      disconnected = Promise.resolve().then(async () => {
        await Promise.all([
          subscriptions.close(),
          workspaceGrant.close(),
          ...inFlight.values(),
        ])
        connections.delete(connection)
      })
      void disconnected.catch(() => {})
      lifetime.abort()
      return disconnected
    }

    function terminate() {
      const active = phase !== 'closed'
      const done = disconnect()
      if (active) peer.close()
      return done
    }

    async function send(
      message: JsonRpcMessage,
      replaceRevoked?: ReplaceRevokedResponse,
    ): Promise<boolean> {
      if (phase === 'closed') return false
      try {
        if (await peer.send(replaceRevoked?.() ?? message, replaceRevoked))
          return true
      } catch {
        // 写入失败和发送背压走相同的连接关闭路径。
      }
      void terminate()
      return false
    }

    function error(id: JsonRpcId | null, payload: JsonRpcError) {
      return send({ jsonrpc: JSON_RPC_VERSION, id, error: payload })
    }

    function initialize(request: JsonRpcRequest) {
      if (phase !== 'new') {
        return error(request.id, {
          code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
          message: 'Already initialized',
        })
      } else if (!InitializeRequestSchema.safeParse(request).success) {
        return error(request.id, {
          code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
          message: 'Invalid params',
        })
      } else {
        phase = 'awaiting-confirmation'
        return send({
          jsonrpc: JSON_RPC_VERSION,
          id: request.id,
          result: initialization,
        })
      }
    }

    async function receive(text: string) {
      if (phase === 'closed') return
      const frame = parseJsonRpcMessage(text)
      if (!frame.success) {
        await error(frame.id, frame.error)
        return
      }
      const request = frame.data
      if (request.method === undefined) return
      if (request.id === undefined) {
        if (
          phase === 'awaiting-confirmation' &&
          InitializedNotificationSchema.safeParse(request).success
        )
          phase = 'ready'
        return
      }
      const { id } = request
      if (inFlight.has(id)) {
        void terminate()
        return
      }
      if (request.method === INITIALIZE_METHOD) {
        await initialize(request)
        return
      }
      if (phase !== 'ready') {
        await error(id, {
          code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
          message: 'Not initialized',
        })
        return
      }
      await dispatch(request)
    }

    async function dispatch(request: JsonRpcRequest) {
      const { id } = request
      const lane =
        request.method === 'turn/interrupt'
          ? 'interrupt'
          : request.method === 'approval/respond'
            ? 'approval'
            : 'ordinary'
      const capacity = lane === 'ordinary' ? options.maxPendingRequests : 1
      if (pending[lane] >= capacity) {
        await error(id, {
          code: HARNESS_RPC_ERROR_CODE,
          message: 'RPC capacity exhausted',
          data: { code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE, retryable: true },
        })
        return
      }
      // 登记后再执行，防止同步断连漏掉正在进入 Core 的请求。
      const task = Promise.resolve()
        .then(async () => {
          if (phase !== 'ready') return
          await dispatchRequest(request, {
            runtime: options.runtime,
            caller,
            signal: lifetime.signal,
            initialization,
            subscriptions,
            ...(observeGrant &&
              initialization.capabilities.transport.subscriptions && {
                watchWorkspaceGrant: (reply) =>
                  workspaceGrant.subscribe(
                    observeGrant,
                    subscriptions.occupiedCount() < subscriptionLimit,
                    reply,
                  ),
              }),
            ...(peer.workspaceRead && { workspaceRead: peer.workspaceRead }),
            ...(peer.browserTurn && { browserTurn: peer.browserTurn }),
            send,
          })
        })
        .catch(async () => {
          await error(id, {
            code: JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
            message: 'Internal error',
          })
        })
      pending[lane]++
      inFlight.set(id, task)
      try {
        await task
      } finally {
        pending[lane]--
        inFlight.delete(id)
      }
    }

    const connection = { receive, disconnect }
    connections.set(connection, terminate)
    return connection
  }

  return Object.freeze({
    connect,
    close() {
      // 先封门，再关闭连接并等待已进入的短 RPC。
      closing ??= Promise.resolve().then(async () => {
        await Promise.all(
          [...connections.values()].map((terminate) => terminate()),
        )
      })
      return closing
    },
  })
}

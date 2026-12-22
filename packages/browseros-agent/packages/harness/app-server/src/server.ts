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
import { JOBS_CHANGED } from '@browseros/harness-protocol/app/jobs'
import { SERVICE_CATALOG_CHANGED } from '@browseros/harness-protocol/app/service-catalog'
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
  type AgentListControl,
  type AgentRefreshControl,
  type AppRuntime,
  type BackgroundControl,
  type BrowserTurnControl,
  type ChatTurnControl,
  dispatchRequest,
  type ExpertRegistrationControl,
  type ExpertTurnControl,
  type InspectionControl,
  type ReplaceRevokedResponse,
  type ServiceCatalogControl,
  type ThreadTurnReadControl,
  type WorkspaceReadControl,
} from './rpc/dispatch-request'
import {
  type AgentDiscoveryWatchControl,
  type AgentListWatchControl,
  createAgentListSubscription,
  discoveryNotification,
  listNotification,
} from './subscriptions/agent-list-subscription'
import { createBrowserDelegationSubscription } from './subscriptions/browser-turn-delegation-subscription'
import { createExpertTurnSubscription } from './subscriptions/expert-turn-subscription'
import {
  createThreadHistorySubscription,
  type HistoryWatchControl,
} from './subscriptions/thread-history-subscription'
import {
  createThreadListSubscription,
  type ThreadListWatchControl,
} from './subscriptions/thread-list-subscription'
import { createThreadSubscriptions } from './subscriptions/thread-subscriptions'
import { createWorkspaceGrantSubscription } from './subscriptions/workspace-grant-subscription'

/** 每连接分别给取消和审批留一个名额，传输写队列计入相同的占用。 */
export const RESERVED_CONTROL_REQUESTS = 2

const taskViewReads = new Set([
  'jobs/list',
  'workflow/list',
  'jobs/read',
  'workflow/read',
  'jobs/events/read',
])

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
  /** 仅本条已兑换签名扩展票的产品连接具有这些受控入口。 */
  readonly listAgents?: AgentListControl
  readonly readExpertSkills?: AgentListControl<'agent/expert/skills/read'>
  readonly readAgentExecution?: ThreadTurnReadControl<'agent/execution/read'>
  readonly locateThreadTurn?: ThreadTurnReadControl<'thread/turn/locate'>
  readonly readThreadTurn?: ThreadTurnReadControl
  readonly inspection?: (
    lifetime: AbortSignal,
    disconnect: () => void,
    protectBackground: () => boolean,
  ) => InspectionControl
  readonly background?: BackgroundControl & {
    watch: ThreadListWatchControl
    onRevoke: (revoke: () => void) => () => void
  }
  readonly serviceCatalog?: ServiceCatalogControl & {
    watch: ThreadListWatchControl
  }
  readonly watchThreadList?: ThreadListWatchControl
  readonly watchHistory?: HistoryWatchControl
  readonly watchAgents?: AgentListWatchControl
  readonly watchDiscovery?: AgentDiscoveryWatchControl
  readonly refreshAgents?: AgentRefreshControl
  readonly expertRegistration?: ExpertRegistrationControl
  readonly readExpertSettings?: AgentListControl<'agent/expert/settings/read'>
  readonly setExpertEnabled?: AgentRefreshControl<'agent/expert/enabled/set'>
  readonly workspaceRead?: WorkspaceReadControl
  readonly chatTurn?: ChatTurnControl
  readonly expertTurn?: ExpertTurnControl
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
    function failConnection() {
      void terminate()
    }
    const workspaceGrant = createWorkspaceGrantSubscription({
      signal: lifetime.signal,
      send,
      failConnection,
    })
    const observeGrant = peer.workspaceRead?.watchGrantChanges
    const observeDelegation = peer.browserTurn?.watchDelegation
    const observeJobs = peer.background?.watch.bind(undefined, caller)
    const tasks = createThreadListSubscription(
      lifetime.signal,
      send,
      failConnection,
      JOBS_CHANGED,
    )
    // 没有 jobs/watch 的手动视图也必须在撤权时丢弃数据。
    // 已有订阅由其 unavailable 通知清空，不在通知前抢先断开。
    let guarded = false
    function protectBackground() {
      if (!peer.background || lifetime.signal.aborted) return false
      if (tasks.occupied || guarded) return true
      try {
        const release = peer.background.onRevoke(() => {
          if (!tasks.occupied) failConnection()
        })
        if (lifetime.signal.aborted) {
          release()
          return false
        }
        lifetime.signal.addEventListener('abort', release, { once: true })
        guarded = true
        return true
      } catch {
        return false
      }
    }
    const inspection = peer.inspection?.(
      lifetime.signal,
      failConnection,
      protectBackground,
    )
    const observeServices = peer.serviceCatalog?.watch.bind(undefined, caller)
    const services = createThreadListSubscription(
      lifetime.signal,
      send,
      failConnection,
      SERVICE_CATALOG_CHANGED,
    )
    const observeThreadList = peer.watchThreadList?.bind(undefined, caller)
    const directory = createThreadListSubscription(
      lifetime.signal,
      send,
      failConnection,
    )
    const observeHistory = peer.watchHistory?.bind(undefined, caller)
    const history = createThreadHistorySubscription(
      lifetime.signal,
      send,
      failConnection,
    )
    const observeExpert = peer.expertTurn?.watch
    const expert = createExpertTurnSubscription(
      lifetime.signal,
      send,
      failConnection,
    )
    const observeAgents = peer.watchAgents
    const observeDiscovery = peer.watchDiscovery
    const agents = createAgentListSubscription(
      lifetime.signal,
      send,
      failConnection,
    )
    const delegation = createBrowserDelegationSubscription(
      lifetime.signal,
      send,
      failConnection,
    )
    const openWorkspaceThreadEvents = peer.workspaceRead?.openThreadEvents
    const subscriptionLimit =
      initialization.capabilities.transport.maxSubscriptionsPerConnection
    function remainingSlots() {
      return (
        subscriptionLimit -
        Number(expert.occupied) -
        Number(workspaceGrant.occupied) -
        Number(delegation.occupied) -
        Number(tasks.occupied) -
        Number(services.occupied) -
        Number(directory.occupied) -
        Number(history.occupied) -
        Number(agents.occupied)
      )
    }
    function hasCapacity() {
      return subscriptions.occupiedCount() < remainingSlots()
    }
    const subscriptions = createThreadSubscriptions({
      caller,
      signal: lifetime.signal,
      limit: () => {
        const remaining = remainingSlots()
        // 签名工作区连接最多跟踪一条线程，先跟踪时仍为授予监听留位。
        return openWorkspaceThreadEvents ? Math.min(1, remaining) : remaining
      },
      open: openWorkspaceThreadEvents
        ? (_caller, params, readOptions) =>
            openWorkspaceThreadEvents(params, readOptions)
        : options.runtime.openThreadEvents.bind(options.runtime),
      send,
      failConnection,
    })
    let disconnected: Promise<void> | undefined

    function disconnect() {
      if (disconnected) return disconnected
      phase = 'closed'
      disconnected = Promise.resolve().then(async () => {
        await Promise.all([
          subscriptions.close(),
          agents.close(),
          delegation.close(),
          tasks.close(),
          services.close(),
          directory.close(),
          history.close(),
          workspaceGrant.close(),
          expert.close(),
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
        request.method === 'turn/interrupt' ||
        request.method === 'browser/turn/interrupt'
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
      if (
        peer.background &&
        taskViewReads.has(request.method) &&
        !protectBackground()
      ) {
        await error(id, {
          code: HARNESS_RPC_ERROR_CODE,
          message: '任务中心授权不可用',
          data: {
            code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
            retryable: false,
          },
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
            ...(observeAgents &&
              initialization.capabilities.transport.subscriptions && {
                watchAgents: (params, reply) =>
                  agents.subscribe(
                    observeAgents,
                    listNotification,
                    caller,
                    params,
                    hasCapacity(),
                    reply,
                  ),
              }),
            ...(observeDiscovery &&
              initialization.capabilities.transport.subscriptions && {
                watchDiscovery: (params, reply) =>
                  agents.subscribe(
                    observeDiscovery,
                    discoveryNotification,
                    caller,
                    params,
                    hasCapacity(),
                    reply,
                  ),
                ...(peer.refreshAgents && {
                  refreshAgents: peer.refreshAgents,
                }),
                ...(peer.expertRegistration && {
                  expertRegistration: peer.expertRegistration,
                }),
                ...(peer.readExpertSettings && {
                  readExpertSettings: peer.readExpertSettings,
                  ...(peer.setExpertEnabled && {
                    setExpertEnabled: peer.setExpertEnabled,
                  }),
                }),
              }),
            ...(inspection && { inspection }),
            ...(peer.background && { background: peer.background }),
            ...(observeJobs &&
              initialization.capabilities.transport.subscriptions && {
                watchJobs: (params, reply) =>
                  tasks.subscribe(observeJobs, params, hasCapacity(), reply),
              }),
            ...(peer.serviceCatalog && { serviceCatalog: peer.serviceCatalog }),
            ...(observeServices &&
              initialization.capabilities.transport.subscriptions && {
                watchServices: (params, reply) =>
                  services.subscribe(
                    observeServices,
                    params,
                    hasCapacity(),
                    reply,
                  ),
              }),
            ...(observeThreadList &&
              initialization.capabilities.transport.subscriptions && {
                watchThreadList: (params, reply) =>
                  directory.subscribe(
                    observeThreadList,
                    params,
                    hasCapacity(),
                    reply,
                  ),
              }),
            ...(observeHistory &&
              initialization.capabilities.transport.subscriptions && {
                watchHistory: (params, reply) =>
                  history.subscribe(
                    observeHistory,
                    params,
                    hasCapacity(),
                    reply,
                  ),
              }),
            ...(observeExpert &&
              initialization.capabilities.transport.subscriptions && {
                watchExpertTurn: (params, reply) =>
                  expert.subscribe(
                    observeExpert,
                    caller,
                    params,
                    hasCapacity(),
                    reply,
                  ),
                unwatchExpertTurn: expert.unwatch,
              }),
            ...(observeDelegation &&
              initialization.capabilities.transport.subscriptions && {
                watchBrowserDelegation: ({ releasable, ...params }, reply) =>
                  delegation.subscribe(
                    observeDelegation,
                    params,
                    hasCapacity(),
                    reply,
                    releasable,
                  ),
                unwatchBrowserDelegation: ({
                  watchId,
                  threadId,
                  turnId,
                  acceptedSeq,
                }) =>
                  delegation.unwatch(
                    watchId,
                    (original) =>
                      original.threadId === threadId &&
                      original.turnId === turnId &&
                      original.acceptedSeq === acceptedSeq,
                  ),
              }),
            ...(observeGrant &&
              initialization.capabilities.transport.subscriptions && {
                watchWorkspaceGrant: (releasable, reply) =>
                  workspaceGrant.subscribe(
                    observeGrant,
                    hasCapacity(),
                    reply,
                    releasable,
                  ),
                unwatchWorkspaceGrant: workspaceGrant.unwatch,
              }),
            ...(peer.listAgents && { listAgents: peer.listAgents }),
            ...(peer.readExpertSkills && {
              readExpertSkills: peer.readExpertSkills,
            }),
            ...(peer.readAgentExecution && {
              readAgentExecution: peer.readAgentExecution,
            }),
            ...(peer.locateThreadTurn && {
              locateThreadTurn: peer.locateThreadTurn,
            }),
            ...(peer.readThreadTurn && { readThreadTurn: peer.readThreadTurn }),
            ...(peer.workspaceRead && { workspaceRead: peer.workspaceRead }),
            ...(peer.chatTurn && { chatTurn: peer.chatTurn }),
            ...(peer.expertTurn && { expertTurn: peer.expertTurn }),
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

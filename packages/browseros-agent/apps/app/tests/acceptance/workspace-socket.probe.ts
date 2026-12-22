import {
  type AgentDiscoveryChanged,
  AgentDiscoveryChangedNotificationSchema,
  type AgentListChanged,
  AgentListChangedNotificationSchema,
} from '@browseros/harness-protocol/app/agent'
import { BrowserTurnDelegationChangedNotificationSchema } from '@browseros/harness-protocol/app/browser-turn'
import {
  ThreadEventNotificationSchema,
  type ThreadSubscribeResult,
  ThreadSubscribeResultSchema,
} from '@browseros/harness-protocol/app/event-stream'
import { HistoryChangedNotificationSchema } from '@browseros/harness-protocol/app/history'
import { ServiceCatalogChangedNotificationSchema } from '@browseros/harness-protocol/app/service-catalog'
import { ThreadListChangedNotificationSchema } from '@browseros/harness-protocol/app/thread'
import { createWebSocketMessageDecoder } from '@browseros/harness-protocol/rpc/websocket-framing'

// 签名扩展实测只记录本页正式组件发给 Harness 的请求。
const calls: { method: string; params?: unknown }[] = []
let interruptedStart: 'request' | 'receipt' | undefined
const holdNext = new Set<string>()
const heldResponses = new Map<
  string,
  { result: unknown; deliver: (replay?: unknown) => void }
>()
const sockets = new Set<WebSocket>()
const delegationHints: string[] = []
const historyHints: string[] = []
const threadListHints: string[] = []
const serviceHints: string[] = []
// 仅在一次性验收 Profile 中查找合成标记。检查只返回布尔值，不把存储或响应正文带回验收进程。
const privateMark =
  /private-ax-body-55|local-(?:alternate|chat|jobs)-fixture-key|background-jobs\.json|claimToken|request_json|secret-mcp-inventory-|HARNESS_NATIVE_MCP_KEY_|private-fixture-token|fixture-(?:private-acp-session|acp-command|acp-stderr-only)|HARNESS_FIXTURE_ACP_MODE|hidden-(?:pem|json|oauth)|authorized-(?:mcp|skills)\.json|trusted-local-skills|https?:\/\/127\.0\.0\.1:\d+\/(?:mcp|chat\/completions)/u
let privateFrame = false
async function publicProjectionOnly() {
  const stored = await Promise.all([
    chrome.storage.local.get(null),
    chrome.storage.session.get(null),
    chrome.storage.sync.get(null),
  ])
  const surface = document.getElementById('harness-sidebar-progress-probe')
  return (
    !privateFrame &&
    !privateMark.test(
      JSON.stringify([
        stored,
        window.sessionStorage,
        window.localStorage,
        surface?.textContent,
      ]),
    )
  )
}
const frameStats = {
  largestRequest: 0,
  largestReply: 0,
  maxPending: 0,
  maxConnected: 0,
  maxBuffered: 0,
  maxSubscriptions: 0,
}
const byteLength = (data: string | ArrayBuffer) =>
  typeof data === 'string'
    ? new TextEncoder().encode(data).length
    : data.byteLength
const watchedMethods = new Set([
  'thread/list/watch',
  'service/catalog/watch',
  'jobs/watch',
  'workspace/read/grant/watch',
  'expert/turn/watch',
  'history/watch',
  'browser/turn/delegation/watch',
  'agent/list/watch',
  'agent/discovery/watch',
])
const agentHints: (AgentListChanged | AgentDiscoveryChanged)[] = []
let heldEvents:
  | {
      notification: ReturnType<typeof ThreadEventNotificationSchema.parse>
      deliver: () => void
    }[]
  | undefined
let dropInterrupt = false
let dropApproval = false
const evidence = {
  receipt: undefined as unknown,
  droppedInterrupt: false,
  threadSubscription: undefined as ThreadSubscribeResult | undefined,
}
function recordHints(response: { method?: string }) {
  if (response.method === 'service/catalog/changed')
    serviceHints.push(
      ServiceCatalogChangedNotificationSchema.parse(response).params.status,
    )
  if (response.method === 'thread/list/changed')
    threadListHints.push(
      ThreadListChangedNotificationSchema.parse(response).params.status,
    )
  if (response.method === 'history/changed')
    historyHints.push(
      HistoryChangedNotificationSchema.parse(response).params.status,
    )
  if (response.method === 'agent/discovery/changed')
    agentHints.push(
      AgentDiscoveryChangedNotificationSchema.parse(response).params,
    )
  if (response.method === 'agent/list/changed')
    agentHints.push(AgentListChangedNotificationSchema.parse(response).params)
  if (response.method === 'browser/turn/delegation/changed')
    delegationHints.push(
      BrowserTurnDelegationChangedNotificationSchema.parse(response).params
        .status,
    )
}
globalThis.WebSocket = class extends WebSocket {
  private receiptId?: string | number
  private threadSubscribeId?: string | number
  private watchingHints = false
  private readonly pendingIds = new Set<string | number>()
  // 按真实成功的观察回执计数，忽略拒绝和已经释放的重放帧。
  private readonly watches = new Map<string | number, string>()
  private readonly subscriptions = new Set<string>()
  private recordSubscription(response: {
    id?: string | number
    method?: string
    params?: { status?: string }
    result?: { status?: string }
  }) {
    if (response.id !== undefined) {
      const method = this.watches.get(response.id)
      this.watches.delete(response.id)
      if (method && response.result) {
        if (method.endsWith('/unwatch'))
          this.subscriptions.delete(method.replace('/unwatch', '/watch'))
        else if (
          response.result.status !== 'ended' &&
          response.result.status !== 'unavailable'
        )
          this.subscriptions.add(method)
      }
    }
    if (
      response.method &&
      (response.params?.status === 'ended' ||
        response.params?.status === 'unavailable')
    )
      this.subscriptions.delete(response.method.replace('/changed', '/watch'))
    frameStats.maxSubscriptions = Math.max(
      frameStats.maxSubscriptions,
      this.subscriptions.size,
    )
  }
  private readonly holding = new Map<string | number, string>()

  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols)
    if (!this.url.endsWith('/harness/ws')) return
    sockets.add(this)
    this.addEventListener(
      'open',
      () => {
        frameStats.maxConnected = Math.max(
          frameStats.maxConnected,
          [...sockets].filter((s) => s.readyState === WebSocket.OPEN).length,
        )
      },
      { once: true },
    )
    this.addEventListener('close', () => sockets.delete(this), { once: true })
    const decode = createWebSocketMessageDecoder(1_048_576)
    // 在正式 Client 装监听器前截获指定响应，其他帧仍由原 Client 处理。
    this.addEventListener('message', (event) => {
      if (
        !this.pendingIds.size &&
        this.receiptId === undefined &&
        this.threadSubscribeId === undefined &&
        !this.watchingHints &&
        this.holding.size === 0 &&
        !heldEvents
      )
        return
      const { data } = event
      if (typeof data !== 'string' && !(data instanceof ArrayBuffer)) return
      frameStats.largestReply = Math.max(
        frameStats.largestReply,
        byteLength(data),
      )
      const text = decode(data)
      if (text === null) return
      if (privateMark.test(text)) privateFrame = true
      const response = JSON.parse(text)
      this.pendingIds.delete(response.id)
      this.recordSubscription(response)
      recordHints(response)
      if (
        this.threadSubscribeId !== undefined &&
        response.id === this.threadSubscribeId
      ) {
        this.threadSubscribeId = undefined
        if (response.result)
          evidence.threadSubscription = ThreadSubscribeResultSchema.parse(
            response.result,
          )
      }
      // 按原顺序暂缓整段 Thread 通知，授予提示和 RPC 回执仍正常交付。
      if (heldEvents && response.method === 'thread/event' && data === text) {
        event.stopImmediatePropagation()
        heldEvents.push({
          notification: ThreadEventNotificationSchema.parse(response),
          deliver: () =>
            this.dispatchEvent(new MessageEvent('message', { data })),
        })
        return
      }
      // 预览、授予、Turn 快照及取消回执可按方法分别延迟交付。
      const method = this.holding.get(response.id)
      if (method && response.result && data === text) {
        this.holding.delete(response.id)
        event.stopImmediatePropagation()
        heldResponses.set(method, {
          result: response.result,
          deliver: (replay) =>
            this.dispatchEvent(
              new MessageEvent('message', {
                // 夹具可回放原接纳快照，保留实际请求的关联 ID。
                data:
                  replay === undefined
                    ? data
                    : JSON.stringify({ ...response, result: replay }),
              }),
            ),
        })
        return
      }
      if (response.id !== this.receiptId || !response.result) return
      event.stopImmediatePropagation()
      evidence.receipt = response.result
      this.close()
    })
  }

  private measure(data: string, id: string | number | undefined) {
    if (privateMark.test(data)) privateFrame = true
    frameStats.largestRequest = Math.max(
      frameStats.largestRequest,
      byteLength(data),
    )
    if (id === undefined) return
    this.pendingIds.add(id)
    frameStats.maxPending = Math.max(
      frameStats.maxPending,
      this.pendingIds.size,
    )
  }

  private pendingWatch(method: string, id?: string | number) {
    if (watchedMethods.has(method)) this.watchingHints = true
    if (
      id !== undefined &&
      (watchedMethods.has(method) || method.endsWith('/unwatch'))
    )
      this.watches.set(id, method)
  }
  override send(data: Parameters<WebSocket['send']>[0]) {
    if (typeof data === 'string' && this.url.endsWith('/harness/ws')) {
      const rpc: { id?: string | number; method?: unknown; params?: unknown } =
        JSON.parse(data)
      if (typeof rpc.method === 'string') {
        this.measure(data, rpc.id)
        this.pendingWatch(rpc.method, rpc.id)
        calls.push({ method: rpc.method, params: rpc.params })
        if (rpc.id !== undefined && holdNext.delete(rpc.method))
          this.holding.set(rpc.id, rpc.method)
      }
      if (rpc.method === 'thread/subscribe' && rpc.id !== undefined)
        this.threadSubscribeId = rpc.id
      if (dropApproval && rpc.method === 'approval/respond') {
        dropApproval = false
        this.close()
        return
      }
      // 在底层 WebSocket 收到帧前截住取消，原页面继续等待回执。
      if (
        dropInterrupt &&
        (rpc.method === 'turn/interrupt' ||
          rpc.method === 'browser/turn/interrupt')
      ) {
        dropInterrupt = false
        evidence.droppedInterrupt = true
        return
      }
      if (
        interruptedStart &&
        (rpc.method === 'jobs/submit' ||
          rpc.method === 'jobs/cancel' ||
          rpc.method === 'workflow/submit' ||
          rpc.method === 'workflow/cancel' ||
          rpc.method === 'workspace/read/start' ||
          rpc.method === 'chat/turn/start' ||
          rpc.method === 'browser/turn/start')
      ) {
        const mode = interruptedStart
        interruptedStart = undefined
        // 提交帧可在发送前丢失，也可由 Host 真正接纳后截住对应回执。
        if (mode === 'request') {
          this.close()
          return
        }
        this.receiptId = rpc.id
      }
    }
    super.send(data)
    if (this.url.endsWith('/harness/ws'))
      frameStats.maxBuffered = Math.max(
        frameStats.maxBuffered,
        this.bufferedAmount,
      )
  }
}
Object.assign(globalThis, {
  // 模拟发起页未使用原生回执，其他页只能依靠 Host 通知。
  harnessWorkspaceCardDropNativeRevokeReceipt: (workspaceId: string) => {
    chrome.browserOS.revokeHarnessWorkspace(workspaceId, () => {
      void chrome.runtime.lastError
    })
  },
  harnessWorkspaceCardCalls: calls,
  harnessFrameStats: frameStats,
  harnessPublicProjectionOnly: publicProjectionOnly,
  harnessServiceHints: serviceHints,
  harnessDelegationHints: delegationHints,
  harnessHistoryHints: historyHints,
  harnessThreadListHints: threadListHints,
  harnessAgentHints: agentHints,
  harnessWorkspaceSocketCount: () => sockets.size,
  harnessWorkspaceCardHoldThreadEvents: () => {
    heldEvents = []
  },
  harnessWorkspaceCardHeldThreadEvents: () =>
    heldEvents?.map(({ notification }) => notification) ?? [],
  harnessWorkspaceCardReleaseThreadEvents: () => {
    const pending = heldEvents
    heldEvents = undefined
    for (const entry of pending ?? []) entry.deliver()
  },
  harnessWorkspaceCardEvidence: evidence,
  harnessWorkspaceCardDropNextInterrupt: () => {
    dropInterrupt = true
  },
  harnessDropNextApproval: () => {
    dropApproval = true
  },
  harnessWorkspaceCardInterruptStart: (mode: 'request' | 'receipt') => {
    interruptedStart = mode
  },
  harnessWorkspaceCardHoldNextResponse: (method: string) => {
    holdNext.add(method)
  },
  harnessWorkspaceCardStopHolding: (method: string) => holdNext.delete(method),
  harnessWorkspaceCardHasHeldResponse: (method: string) =>
    heldResponses.has(method),
  harnessWorkspaceCardHeldResult: (method: string) =>
    heldResponses.get(method)?.result,
  harnessWorkspaceCardReleaseResponse: (method: string, replay?: unknown) => {
    const response = heldResponses.get(method)
    heldResponses.delete(method)
    if (!response) return false
    response.deliver(replay)
    return true
  },
  // 关闭本页的真实套接字并保留文档，也用于释放产品的两条连接配额。
  harnessWorkspaceCardDisconnect: async () => {
    await Promise.all(
      [...sockets].map(
        (socket) =>
          new Promise<void>((resolve) => {
            socket.addEventListener('close', () => resolve(), { once: true })
            socket.close()
          }),
      ),
    )
  },
})

import {
  ThreadEventNotificationSchema,
  type ThreadSubscribeResult,
  ThreadSubscribeResultSchema,
} from '@browseros/harness-protocol/app/event-stream'
import { createWebSocketMessageDecoder } from '@browseros/harness-protocol/rpc/websocket-framing'
import { createRoot } from 'react-dom/client'
import { HarnessWorkspaceReadCard } from './HarnessWorkspaceReadCard'

// 签名扩展实测只记录正式卡片发给 Harness 的请求。
const calls: { method: string; params?: unknown }[] = []
let interruptedStart: 'request' | 'receipt' | undefined
const holdNext = new Set<string>()
const heldResponses = new Map<
  string,
  { result: unknown; deliver: (replay?: unknown) => void }
>()
const sockets = new Set<WebSocket>()
let heldEvents:
  | {
      notification: ReturnType<typeof ThreadEventNotificationSchema.parse>
      deliver: () => void
    }[]
  | undefined
let dropInterrupt = false
const evidence = {
  receipt: undefined as unknown,
  droppedInterrupt: false,
  threadSubscription: undefined as ThreadSubscribeResult | undefined,
}
globalThis.WebSocket = class extends WebSocket {
  private receiptId?: string | number
  private threadSubscribeId?: string | number
  private readonly holding = new Map<string | number, string>()

  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols)
    if (!this.url.endsWith('/harness/ws')) return
    sockets.add(this)
    this.addEventListener('close', () => sockets.delete(this), { once: true })
    const decode = createWebSocketMessageDecoder(1_048_576)
    // 在正式 Client 装监听器前截获指定响应，其他帧仍由原 Client 处理。
    this.addEventListener('message', (event) => {
      if (
        this.receiptId === undefined &&
        this.threadSubscribeId === undefined &&
        this.holding.size === 0 &&
        !heldEvents
      )
        return
      const { data } = event
      if (typeof data !== 'string' && !(data instanceof ArrayBuffer)) return
      const text = decode(data)
      if (text === null) return
      const response = JSON.parse(text)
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

  override send(data: Parameters<WebSocket['send']>[0]) {
    if (typeof data === 'string' && this.url.endsWith('/harness/ws')) {
      const rpc: { id?: string | number; method?: unknown; params?: unknown } =
        JSON.parse(data)
      if (typeof rpc.method === 'string') {
        calls.push({ method: rpc.method, params: rpc.params })
        if (rpc.id !== undefined && holdNext.delete(rpc.method))
          this.holding.set(rpc.id, rpc.method)
      }
      if (rpc.method === 'thread/subscribe' && rpc.id !== undefined)
        this.threadSubscribeId = rpc.id
      // 在底层 WebSocket 收到帧前截住取消，原页面继续等待回执。
      if (dropInterrupt && rpc.method === 'turn/interrupt') {
        dropInterrupt = false
        evidence.droppedInterrupt = true
        return
      }
      if (interruptedStart && rpc.method === 'workspace/read/start') {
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
  harnessWorkspaceCardInterruptStart: (mode: 'request' | 'receipt') => {
    interruptedStart = mode
  },
  harnessWorkspaceCardHoldNextResponse: (method: string) => {
    holdNext.add(method)
  },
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

// 新标签页挂载正式卡片，独立于原标签页中的任务数据。
const container = document.createElement('div')
container.id = 'harness-workspace-card-probe'
document.body.append(container)
createRoot(container).render(<HarnessWorkspaceReadCard />)

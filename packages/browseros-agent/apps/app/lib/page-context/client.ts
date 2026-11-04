import { resolvePanelTabId } from '@/lib/browseros/panelTab'
import {
  type LocalPageContext,
  PAGE_CONTEXT_PORT,
  type PageContextCommand,
  type PageContextEvent,
  type PageContextSnapshot,
} from './types'

/** Metadata subscriptions are cheap; full DOM is retrieved only by explicit read(). */
export class LocalPageContextClient {
  private port?: chrome.runtime.Port
  private ownerTabId?: number
  private tabIds?: number[]
  private stopped = false
  private heartbeat?: ReturnType<typeof setInterval>
  private reconnect?: ReturnType<typeof setTimeout>
  private readonly reads = new Map<
    string,
    {
      resolve(value: LocalPageContext | undefined): void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(
    private readonly onSnapshot: (snapshot: PageContextSnapshot) => void,
    private readonly onError: (message: string) => void,
  ) {}

  async start(): Promise<void> {
    this.ownerTabId = await resolvePanelTabId()
    if (this.stopped) return
    if (this.ownerTabId === undefined) {
      this.onError('无法确定扩展所属标签页')
      return
    }
    this.connect()
    // Messages keep the MV3 worker alive while a panel is open. After worker
    // restart reconnect restores bindings and captures again; DOM is never persisted.
    this.heartbeat = setInterval(() => this.send({ type: 'snapshot' }), 20_000)
  }

  bind(tabIds: number[]): void {
    this.tabIds = [...new Set(tabIds)]
    this.send({ type: 'bind', tabIds: this.tabIds })
  }

  refresh(): void {
    this.send({ type: 'refresh' })
  }

  read(tabId: number): Promise<LocalPageContext | undefined> {
    if (!this.port) return Promise.reject(new Error('本地页面上下文未连接'))
    const requestId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.reads.delete(requestId)
        reject(new Error('读取本地页面上下文超时'))
      }, 5_000)
      this.reads.set(requestId, { resolve, timer })
      this.send({ type: 'read', tabId, requestId })
    })
  }

  stop(): void {
    this.stopped = true
    clearInterval(this.heartbeat)
    clearTimeout(this.reconnect)
    this.port?.disconnect()
    this.clearReads()
  }

  private connect(): void {
    if (this.stopped || this.ownerTabId === undefined) return
    try {
      const port = chrome.runtime.connect({ name: PAGE_CONTEXT_PORT })
      this.port = port
      port.onMessage.addListener((event: PageContextEvent) => {
        if (event.type === 'snapshot') {
          this.tabIds = event.snapshot.tabIds
          this.onSnapshot(event.snapshot)
        } else if (event.type === 'context') {
          const pending = this.reads.get(event.requestId)
          if (pending) {
            clearTimeout(pending.timer)
            pending.resolve(event.context)
            this.reads.delete(event.requestId)
          }
        } else if (event.type === 'error') this.onError(event.message)
      })
      port.onDisconnect.addListener(() => {
        // Read lastError locally to avoid Chrome's unhandled-port warning; never log page data.
        void chrome.runtime.lastError
        if (this.port === port) this.port = undefined
        this.clearReads()
        if (!this.stopped) {
          this.onError('本地页面上下文连接已断开，正在重连')
          this.reconnect = setTimeout(() => this.connect(), 1_000)
        }
      })
      this.send({
        type: 'open',
        ownerTabId: this.ownerTabId,
        tabIds: this.tabIds,
      })
    } catch {
      this.onError('本地页面上下文连接失败，正在重连')
      this.reconnect = setTimeout(() => this.connect(), 1_000)
    }
  }

  private send(command: PageContextCommand): void {
    try {
      this.port?.postMessage(command)
    } catch {
      this.onError('本地页面上下文通信失败')
    }
  }

  private clearReads(): void {
    for (const pending of this.reads.values()) {
      clearTimeout(pending.timer)
      pending.resolve(undefined)
    }
    this.reads.clear()
  }
}

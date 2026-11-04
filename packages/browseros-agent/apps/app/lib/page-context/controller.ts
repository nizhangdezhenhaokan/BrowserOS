import { matchPrerequisitePage } from './rules'
import {
  CAPTURE_TIMEOUT_MS,
  type CaptureResult,
  type LocalPageContext,
  type PageCaptureError,
  type PageContextSnapshot,
} from './types'

export interface PageDocument {
  documentId: string
  url: string
}
export interface PageContextDeps {
  getTab(tabId: number): Promise<{
    id?: number
    windowId: number
    title?: string
    url?: string
    status?: string
  }>
  getDocument(tabId: number): Promise<PageDocument | undefined>
  capture(tabId: number, url: string, ruleId: string): Promise<CaptureResult>
  timeoutMs?: number
}

/** Authoritative, volatile state. Independent of React, chat, storage and servers. */
export class LocalPageContextController {
  private readonly owners = new Map<number, Set<number>>()
  private readonly pages = new Map<number, LocalPageContext>()
  private readonly epochs = new Map<number, number>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly deps: PageContextDeps) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async open(ownerTabId: number, restoredTabIds?: number[]): Promise<void> {
    if (!this.owners.has(ownerTabId))
      return this.bind(ownerTabId, restoredTabIds ?? [ownerTabId])
    await this.refreshOwner(ownerTabId)
  }

  async bind(ownerTabId: number, tabIds: number[]): Promise<void> {
    this.owners.set(ownerTabId, new Set(tabIds))
    this.prune()
    this.emit()
    await this.refreshOwner(ownerTabId)
  }

  async refreshOwner(ownerTabId: number): Promise<void> {
    await Promise.all(
      [...(this.owners.get(ownerTabId) ?? [])].map((id) =>
        this.refresh(id, true),
      ),
    )
  }

  snapshot(ownerTabId: number): PageContextSnapshot {
    return {
      ownerTabId,
      tabIds: [...(this.owners.get(ownerTabId) ?? [])],
      pages: [...(this.owners.get(ownerTabId) ?? [])].flatMap((tabId) => {
        const page = this.pages.get(tabId)
        if (!page) return []
        const { dom, ...summary } = page
        return [{ ...summary, domLength: dom?.length ?? 0 }]
      }),
    }
  }

  read(ownerTabId: number, tabId: number): LocalPageContext | undefined {
    const page =
      this.owners.get(ownerTabId)?.has(tabId) && this.pages.get(tabId)
    return page
      ? { ...page, error: page.error && { ...page.error } }
      : undefined
  }

  /** Clear stale DOM at navigation start, including same-URL reloads. */
  invalidate(tabId: number, url?: string, documentId?: string): void {
    if (!this.isBound(tabId)) return
    this.bump(tabId)
    const previous = this.pages.get(tabId)
    const actualUrl = url ?? previous?.url ?? ''
    const rule = matchPrerequisitePage(actualUrl)
    this.pages.set(tabId, {
      tabId,
      windowId: previous?.windowId ?? -1,
      title: previous?.title ?? '',
      url: actualUrl,
      documentId,
      matchedRuleId: rule?.id,
      status: rule ? 'loading' : 'unmatched',
    })
    this.emit()
  }

  failNavigation(tabId: number): void {
    this.invalidate(tabId)
    const page = this.pages.get(tabId)
    if (page)
      this.fail(tabId, page, {
        code: 'DOCUMENT_UNAVAILABLE',
        message: '目标页面加载失败',
      })
  }

  closeTab(tabId: number): void {
    this.owners.delete(tabId)
    this.bump(tabId)
    const page = this.pages.get(tabId)
    if (page)
      this.fail(
        tabId,
        page,
        { code: 'TAB_CLOSED', message: '目标标签页已关闭' },
        'closed',
      )
    this.prune()
    this.emit()
  }

  async refresh(tabId: number, force = false): Promise<void> {
    if (!this.isBound(tabId)) return
    if (force) this.invalidate(tabId)
    const observedEpoch = this.epochs.get(tabId)
    const unchanged = () =>
      this.isBound(tabId) && observedEpoch === this.epochs.get(tabId)
    let tab: Awaited<ReturnType<PageContextDeps['getTab']>>
    try {
      tab = await this.deps.getTab(tabId)
    } catch {
      if (unchanged()) {
        const page = this.pages.get(tabId) ?? {
          tabId,
          windowId: -1,
          title: '',
          url: '',
          status: 'closed' as const,
        }
        this.fail(
          tabId,
          page,
          { code: 'TAB_CLOSED', message: '目标标签页不存在或已关闭' },
          'closed',
        )
      }
      return
    }
    if (!unchanged()) return
    const rule = matchPrerequisitePage(tab.url ?? '')
    const base: LocalPageContext = {
      tabId,
      windowId: tab.windowId,
      title: tab.title ?? '',
      url: tab.url ?? '',
      matchedRuleId: rule?.id,
      status: rule ? 'loading' : 'unmatched',
    }
    if (tab.status === 'loading') {
      this.bump(tabId)
      this.pages.set(tabId, base)
      this.emit()
      return
    }
    let document: PageDocument | undefined
    try {
      document = await this.deps.getDocument(tabId)
    } catch {
      /* Explicit failure below for matching pages. */
    }
    if (!unchanged()) return
    base.documentId = document?.documentId
    if (!rule) {
      this.bump(tabId)
      this.pages.set(tabId, base)
      this.emit()
      return
    }
    if (!document || document.url !== base.url) {
      this.fail(tabId, base, {
        code: 'DOCUMENT_UNAVAILABLE',
        message: '无法确认目标主文档标识或网址',
      })
      return
    }
    const previous = this.pages.get(tabId)
    if (
      !force &&
      previous?.url === base.url &&
      previous.documentId === document.documentId &&
      (previous.status === 'captured' || previous.status === 'capturing')
    ) {
      this.pages.set(tabId, {
        ...previous,
        title: base.title,
        windowId: base.windowId,
      })
      this.emit()
      return
    }
    const epoch = this.bump(tabId)
    const current = () =>
      this.isBound(tabId) && epoch === this.epochs.get(tabId)
    this.pages.set(tabId, { ...base, status: 'capturing' })
    this.emit()
    try {
      // Content injection can lag the complete event. Retry transport twice;
      // business readiness has its own bounded sampling in the content script.
      const result = await this.withTimeout(async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await this.deps.capture(tabId, base.url, rule.id)
          } catch {
            if (!current())
              throw {
                code: 'DOCUMENT_CHANGED',
                message: '采集绑定或文档已变化',
              }
            if (attempt >= 2)
              throw {
                code: 'CONTENT_UNAVAILABLE',
                message: '目标网页内容脚本不可用，已重试 2 次',
              }
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
        }
      })
      if (!current()) return
      if (!result.ok) {
        this.fail(tabId, base, result.error)
        return
      }
      const [latest, latestTab] = await Promise.all([
        this.deps.getDocument(tabId),
        this.deps.getTab(tabId),
      ])
      if (!current()) return
      if (
        latest?.documentId !== document.documentId ||
        latest.url !== base.url ||
        latestTab.url !== base.url ||
        result.url !== base.url
      ) {
        this.fail(tabId, base, {
          code: 'DOCUMENT_CHANGED',
          message: '返回结果时目标文档或网址已变化',
        })
        return
      }
      this.pages.set(tabId, {
        ...base,
        windowId: latestTab.windowId,
        title: result.title,
        dom: result.dom,
        capturedAt: result.capturedAt,
        status: 'captured',
      })
      this.emit()
    } catch (error) {
      if (!current()) return
      const known = error as PageCaptureError | undefined
      this.fail(
        tabId,
        base,
        known?.code
          ? known
          : { code: 'CAPTURE_FAILED', message: '本地 DOM 采集或文档校验失败' },
      )
    }
  }

  private async withTimeout<T>(operation: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject({ code: 'TIMEOUT', message: '本地 DOM 采集超时' }),
            this.deps.timeoutMs ?? CAPTURE_TIMEOUT_MS,
          )
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  private fail(
    tabId: number,
    base: LocalPageContext,
    error: PageCaptureError,
    status: 'failed' | 'closed' = 'failed',
  ) {
    const { dom: _dom, capturedAt: _capturedAt, ...info } = base
    this.pages.set(tabId, { ...info, status, error })
    this.emit()
  }

  private isBound(tabId: number): boolean {
    return [...this.owners.values()].some((tabs) => tabs.has(tabId))
  }

  private bump(tabId: number): number {
    const next = (this.epochs.get(tabId) ?? 0) + 1
    this.epochs.set(tabId, next)
    return next
  }

  private prune(): void {
    for (const tabId of this.pages.keys()) {
      if (!this.isBound(tabId)) {
        this.pages.delete(tabId)
        this.bump(tabId)
      }
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

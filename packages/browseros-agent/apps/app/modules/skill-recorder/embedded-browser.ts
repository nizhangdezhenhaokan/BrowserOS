import {
  type BrowserOperationInput,
  type RecordedBrowserEvent,
  recordedBrowserEventSchema,
} from '@browseros/shared/schemas/recorded-replay'
import type { ReplayMarkerKind } from '@/lib/messaging/runtime/runtimeMessages'
import { commandRecorderPanel } from './client'

type GuestView = HTMLElement & {
  src: string
  addContentScripts(rules: unknown[]): void
  setRecorderPasswordSaving?(enabled: boolean): void
  executeScript(
    options: { code: string; allFrames?: boolean },
    callback: (results?: unknown[]) => void,
  ): void
  back(): void
  forward(): void
  reload(): void
  canGoBack(): boolean
  canGoForward(): boolean
}

type GuestNavigation = Event & { url: string; isTopLevel: boolean }
type GuestNewWindow = Event & {
  targetUrl: string
  window: { attach(view: GuestView): void; discard(): void }
  windowOpenDisposition: string
}

export type EmbeddedTab = {
  id: number
  token: string
  view: GuestView
  url: string
  ready: boolean
  documentVersion: number
  canGoBack: boolean
  canGoForward: boolean
  historyAction?: 'go_back' | 'go_forward' | 'reload'
}

function webUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
}

export function supportsEmbeddedBrowser() {
  return (
    typeof (document.createElement('webview') as Partial<GuestView>)
      .addContentScripts === 'function'
  )
}

export class EmbeddedBrowser {
  readonly tabs: EmbeddedTab[] = []
  active?: EmbeddedTab
  error?: string
  private nextTabId = 1
  private capture?: { baseUrl: string; windowId: number; session: string }
  private captureVersion = 0
  private writes: Promise<unknown> = Promise.resolve()
  private closed = false
  private selection = 0
  private script = ''
  private baseUrl?: string
  private windowId?: number
  private container?: HTMLElement
  private readonly commands = new Map<
    string,
    {
      tab: EmbeddedTab
      acknowledge(accepted: boolean): void
      finish(): void
    }
  >()

  constructor(
    readonly panelId: string,
    readonly initialUrl: string,
    private readonly update: () => void,
  ) {}

  async initialize(container: HTMLElement) {
    this.container = container
    chrome.runtime.onMessage.addListener(this.receive)
    // WXT bundles the same page collector used by the regular recording tab.
    const response = await fetch(chrome.runtime.getURL('embedded-recording.js'))
    if (!response.ok) throw new Error('无法加载内嵌网页录制脚本。')
    this.script = await response.text()
    if (!this.closed) {
      const tab = this.createTab(this.initialUrl)
      tab.view.src = this.initialUrl
    }
  }

  private createTab(url: string) {
    const view = document.createElement('webview') as GuestView
    view.setAttribute('partition', 'persist:browseros-automation-recorder')
    view.setAttribute('aria-label', '录制网页')
    view.className = 'absolute inset-0 size-full'
    const tab: EmbeddedTab = {
      id: this.nextTabId++,
      token: crypto.randomUUID(),
      view,
      url,
      ready: false,
      documentVersion: 0,
      canGoBack: false,
      canGoForward: false,
    }
    this.container?.append(view)
    this.tabs.push(tab)
    this.operation({ operation: 'create_tab', tab: tab.id })
    view.addContentScripts([
      {
        name: 'browseros-recording',
        matches: ['http://*/*', 'https://*/*'],
        all_frames: true,
        run_at: 'document_start',
        js: { code: this.collectorSource(tab) },
      },
    ])
    view.addEventListener('newwindow', (event) => {
      event.preventDefault()
      const request = event as GuestNewWindow
      if (
        request.targetUrl &&
        !webUrl(request.targetUrl) &&
        request.targetUrl !== 'about:blank'
      ) {
        request.window.discard()
        return
      }
      const popup = this.createTab(request.targetUrl || 'about:blank')
      request.window.attach(popup.view)
      if (request.windowOpenDisposition !== 'new_background_tab')
        void this.activate(popup)
    })
    view.addEventListener('loadcommit', (event) => {
      const navigation = event as GuestNavigation
      if (!navigation.isTopLevel || !webUrl(navigation.url)) return
      tab.documentVersion++
      tab.ready = false
      this.setVisibility(tab, this.active === tab)
      tab.url = navigation.url
      tab.canGoBack = view.canGoBack()
      tab.canGoForward = view.canGoForward()
      if (this.active === tab) this.error = undefined
      this.operation({
        operation: tab.historyAction ?? 'navigate',
        tab: tab.id,
        url: tab.url,
      })
      tab.historyAction = undefined
      this.update()
    })
    view.addEventListener('loadstop', () => void this.preparePage(tab))
    view.addEventListener('loadabort', (event) => {
      const failure = event as Event & { code: number; isTopLevel: boolean }
      if (this.active === tab && failure.isTopLevel && failure.code !== -3) {
        this.error = '网页加载失败，请检查地址后重新加载。'
        this.update()
      }
    })
    view.addEventListener('exit', () => {
      tab.ready = false
      if (tab === this.active) this.error = '网页已退出，请重新加载。'
      this.update()
    })
    view.addEventListener('close', () => void this.closeTab(tab))
    if (!this.active) void this.activate(tab)
    else this.setVisibility(tab, false)
    this.update()
    return tab
  }

  private setVisibility(tab: EmbeddedTab, visible: boolean) {
    tab.view.classList.toggle('invisible', !visible)
    tab.view.inert = !visible || !tab.ready
    tab.view.setRecorderPasswordSaving?.(visible && !!this.capture)
  }

  private collectorSource(tab: EmbeddedTab) {
    return `(() => {
      if (!globalThis.browserosRecorder) {
        const recorderGuestToken = ${JSON.stringify(tab.token)};
        ${this.script}
      }
      return Boolean(globalThis.browserosRecorder);
    })()`
  }

  private async preparePage(tab: EmbeddedTab) {
    if (!webUrl(tab.url)) return
    const version = tab.documentVersion
    // Pending popup documents can begin loading before their new view is attached.
    const ready = await this.execute(tab, this.collectorSource(tab), true)
    if (!this.tabs.includes(tab) || tab.documentVersion !== version) return
    tab.ready = ready?.includes(true) ?? false
    this.setVisibility(tab, this.active === tab)
    if (this.active === tab) {
      if (tab.ready && this.capture) void this.command(tab, 'refresh', true)
      if (!tab.ready) this.error = '无法连接网页操作采集，请重新加载网页。'
    }
    this.update()
  }

  async activate(tab: EmbeddedTab) {
    const selection = ++this.selection
    if (this.active === tab) return
    if (this.active && this.capture) {
      await this.flush()
    }
    if (selection !== this.selection || !this.tabs.includes(tab)) return
    if (this.active) this.setVisibility(this.active, false)
    this.active = tab
    this.error = undefined
    this.setVisibility(tab, true)
    this.operation({ operation: 'switch_tab', tab: tab.id })
    if (tab.ready) void this.command(tab, 'refresh', true)
    this.update()
  }

  async closeTab(tab: EmbeddedTab) {
    if (this.active === tab && this.capture) await this.flush()
    const index = this.tabs.indexOf(tab)
    if (index === -1) return
    this.operation({ operation: 'close_tab', tab: tab.id })
    tab.view.remove()
    this.tabs.splice(index, 1)
    if (this.active === tab) {
      this.active = undefined
      const next = this.tabs[Math.min(index, this.tabs.length - 1)]
      if (next) void this.activate(next)
    }
    this.update()
  }

  navigate(action: NonNullable<EmbeddedTab['historyAction']>) {
    const tab = this.active
    if (!tab) {
      if (action === 'reload') {
        const created = this.createTab(this.initialUrl)
        created.view.src = this.initialUrl
      }
      return
    }
    tab.historyAction = action
    if (action === 'go_back') tab.view.back()
    else if (action === 'go_forward') tab.view.forward()
    else tab.view.reload()
  }

  async recordingWindow(baseUrl: string) {
    const host = await chrome.tabs.getCurrent()
    if (host?.windowId === undefined)
      throw new Error('无法定位录制区所在的浏览器窗口。')
    if (!this.active?.ready) throw new Error('请等待录制网页加载完成。')
    if (!(await this.command(this.active, 'refresh', true)))
      throw new Error('无法连接内嵌网页的操作采集。请重新加载网页。')
    this.baseUrl = baseUrl
    this.windowId = host.windowId
    return {
      id: host.windowId,
      title: host.title || '自动化中心',
      embeddedId: this.panelId,
      initialUrl: this.initialUrl,
    }
  }

  connect(baseUrl: string) {
    this.baseUrl = baseUrl
  }

  async resume(baseUrl: string) {
    const windowId = this.windowId
    if (windowId === undefined || this.closed) return
    const version = ++this.captureVersion
    const params = new URLSearchParams({
      windowId: String(windowId),
      embeddedId: this.panelId,
    })
    const response = await fetch(`${baseUrl}/skill-recorder/replay?${params}`, {
      signal: AbortSignal.timeout(2500),
    })
    const result = await response.json()
    if (!response.ok || typeof result.session !== 'string')
      throw new Error('无法连接内嵌网页录制会话。')
    if (this.closed || version !== this.captureVersion) return
    this.capture = { baseUrl, windowId, session: result.session }
    if (this.active?.ready) {
      const tab = this.active
      const ready = await this.command(tab, 'refresh', true)
      if (version !== this.captureVersion || this.active !== tab) return
      if (!ready) {
        this.pause()
        throw new Error('无法连接内嵌网页的操作采集。请重新加载网页。')
      }
      tab.view.setRecorderPasswordSaving?.(true)
    }
  }

  async setRecordingStatus(
    baseUrl: string,
    status: { recording: boolean; paused: boolean },
  ) {
    if (status.recording && !status.paused) await this.resume(baseUrl)
    else this.pause()
  }

  pause() {
    this.captureVersion++
    if (!this.capture) return
    this.capture = undefined
    this.active?.view.setRecorderPasswordSaving?.(false)
  }

  async flush() {
    if (this.active?.ready) await this.command(this.active, 'flush', true)
    await this.writes
  }

  async mark(kind: ReplayMarkerKind) {
    if (!this.active?.ready || !(await this.command(this.active, kind)))
      throw new Error('未能保存采集标记，请确认网页已加载并重试。')
  }

  private command(
    tab: EmbeddedTab,
    action: 'refresh' | 'flush' | ReplayMarkerKind,
    allFrames = false,
  ) {
    return new Promise<boolean>((resolve) => {
      const id = crypto.randomUUID()
      let expected: number | undefined
      let acknowledgements = 0
      let accepted = false
      const finish = () => {
        window.clearTimeout(timer)
        this.commands.delete(id)
        resolve(accepted)
      }
      const timer = window.setTimeout(finish, 1600)
      this.commands.set(id, {
        tab,
        acknowledge(result) {
          accepted ||= result
          acknowledgements++
          if (expected !== undefined && acknowledgements >= expected) finish()
        },
        finish,
      })
      const code = `(() => {
        if (!globalThis.browserosRecorder) return false;
        void globalThis.browserosRecorder.command(${JSON.stringify(id)}, ${JSON.stringify(action)});
        return true;
      })()`
      void this.execute(tab, code, allFrames).then((results) => {
        expected = (results ?? []).filter((value) => value === true).length
        if (acknowledgements >= expected) finish()
      })
    })
  }

  private execute(tab: EmbeddedTab, code: string, allFrames: boolean) {
    return new Promise<unknown[] | undefined>((resolve) => {
      const timer = window.setTimeout(() => resolve(undefined), 1200)
      const done = (results?: unknown[]) => {
        window.clearTimeout(timer)
        resolve(results)
      }
      try {
        tab.view.executeScript({ code, allFrames }, (results) =>
          done(chrome.runtime.lastError ? undefined : results),
        )
      } catch {
        done()
      }
    })
  }

  private receive = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    reply: (value: string | boolean | null) => void,
  ) => {
    if (
      sender.id !== chrome.runtime.id ||
      !message ||
      typeof message !== 'object' ||
      !('recorderGuestToken' in message) ||
      !('action' in message)
    )
      return
    const tab = this.tabs.find(
      ({ token }) => token === message.recorderGuestToken,
    )
    if (!tab) return
    if (
      message.action === 'acknowledge' &&
      'id' in message &&
      typeof message.id === 'string'
    ) {
      const command = this.commands.get(message.id)
      if (command?.tab === tab)
        command.acknowledge('accepted' in message && message.accepted === true)
      reply(true)
      return
    }
    const session = this.active === tab ? this.capture?.session : undefined
    if (message.action === 'session') {
      reply(session ?? null)
      return
    }
    if (
      message.action !== 'record' ||
      !session ||
      !('session' in message) ||
      message.session !== session ||
      !('event' in message) ||
      !message.event ||
      typeof message.event !== 'object'
    ) {
      reply(false)
      return
    }
    const frameUrl = sender.url ?? ('url' in message ? message.url : undefined)
    if (!webUrl(frameUrl) || !webUrl(tab.url)) {
      reply(false)
      return
    }
    const event = recordedBrowserEventSchema.safeParse({
      ...message.event,
      tab: tab.id,
      url: tab.url,
      frame: frameUrl === tab.url ? undefined : frameUrl,
    })
    if (!event.success) {
      reply(false)
      return
    }
    void this.send(event.data).then(reply)
    return true
  }

  private operation(event: BrowserOperationInput) {
    void this.send(event)
  }

  private send(event: RecordedBrowserEvent | BrowserOperationInput) {
    const capture = this.capture
    if (!capture) return Promise.resolve(false)
    const { baseUrl, ...context } = capture
    const write = this.writes
      .then(async () => {
        const response = await fetch(`${baseUrl}/skill-recorder/replay`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...context, embeddedId: this.panelId, event }),
          signal: AbortSignal.timeout(2000),
        })
        return response.ok
      })
      .catch(() => false)
    this.writes = write
    return write
  }

  close = () => {
    if (this.closed) return
    this.closed = true
    this.pause()
    for (const command of this.commands.values()) command.finish()
    chrome.runtime.onMessage.removeListener(this.receive)
    for (const tab of this.tabs) tab.view.remove()
    this.tabs.length = 0
    if (this.baseUrl)
      void commandRecorderPanel(this.baseUrl, this.panelId, 'close').catch(
        () => undefined,
      )
  }
}

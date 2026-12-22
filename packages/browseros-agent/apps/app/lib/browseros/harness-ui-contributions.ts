import {
  createClientPlugins,
  type PresentationSource,
} from '@browseros/harness-client-ui/plugins'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import { UiContributionsSchema } from '@browseros/harness-protocol/app/ui-contributions'
import { clientPluginManifest } from '@/entrypoints/sidepanel/plugin-manifest'
import type { createBrowserOSHarnessClient } from './harness-connection'
import {
  lendPresentationReader,
  observeForeground,
} from './harness-panel-activity'
import {
  captureHarnessReceiptBinding,
  type HarnessReceiptBinding,
} from './harness-session-receipt'
import { watchThreadConnection } from './harness-thread-watch-connection'

type Client = ReturnType<typeof createBrowserOSHarnessClient>
let page: ReturnType<typeof createPage> | undefined

function createPage(binding: HarnessReceiptBinding) {
  const identity = JSON.stringify(binding)
  const runtime = createClientPlugins(clientPluginManifest)
  let consumers = 0
  let stop: (() => void) | undefined
  let active: AbortController | undefined
  let detail: AbortSignal | undefined
  let detailClient: Client | undefined
  let closed = false
  let request = 0
  let previous: string | undefined
  function invalidate() {
    ++request
    previous = undefined
    runtime.clear()
  }
  async function read(client: Client, signal: AbortSignal) {
    const id = ++request
    try {
      const data = UiContributionsSchema.parse(
        await client.request(
          'ui/contributions/read',
          {},
          { signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) },
        ),
      )
      if (id !== request || closed || signal.aborted) return
      if (!data.observable) return invalidate()
      const fingerprint = JSON.stringify(data)
      if (fingerprint === previous) return
      runtime.sync(identity, data)
      previous = fingerprint
    } catch {
      if (id === request) invalidate()
    }
  }
  function standby(busy: boolean) {
    active?.abort()
    active = undefined
    if (detail && !detail.aborted && detailClient) {
      if (!previous) void read(detailClient, detail)
      return
    }
    invalidate()
    if (busy || !consumers || closed) return
    const controller = new AbortController()
    active = controller
    // 同一面板的短读取交接期间不取票。只有可见受管展示需要服务观察。
    queueMicrotask(() => {
      const { signal } = controller
      if (signal.aborted) return
      let refresh: (() => void) | undefined
      void watchThreadConnection(binding, signal, {
        purpose: 'presentation',
        method: 'service/catalog/changed',
        subscribe: (client, signal) =>
          client.request('service/catalog/watch', {}, { signal }),
        ready(client, watching, connected) {
          if (!watching || !managed(client.initialization)) {
            controller.abort()
            return
          }
          lendPresentationReader(client, connected)
          let dirty = false
          let pending = false
          async function load() {
            dirty = true
            if (pending) return
            pending = true
            try {
              while (dirty && !connected.aborted) {
                dirty = false
                await read(client, connected)
              }
            } finally {
              pending = false
            }
          }
          refresh = () => void load()
          refresh()
        },
        changed() {
          if (!signal.aborted) {
            ++request
            refresh?.()
          }
        },
        unavailable() {
          if (!signal.aborted) {
            invalidate()
            controller.abort()
          }
        },
        reconnecting() {
          refresh = undefined
          invalidate()
        },
      }).catch(() => {
        if (!signal.aborted) invalidate()
      })
    })
  }
  function release() {
    stop?.()
    stop = undefined
    active?.abort()
    active = undefined
    invalidate()
  }
  const source: PresentationSource = {
    getSnapshot: runtime.source.getSnapshot,
    subscribe(listener) {
      if (closed) return () => {}
      const unwatch = runtime.source.subscribe(listener)
      if (++consumers === 1) stop = observeForeground(standby)
      let released = false
      return () => {
        if (released) return
        released = true
        unwatch()
        if (!--consumers) release()
      }
    },
  }
  return {
    identity,
    source,
    // 专家历史已占满两个订阅，沿原执行的无数据失效提示补读。
    async borrow(client: Client, signal: AbortSignal) {
      if (closed || signal.aborted) return
      if (detail !== signal) {
        active?.abort()
        detailClient = client
        detail = signal
        signal.addEventListener(
          'abort',
          () => {
            if (detail !== signal) return
            detail = undefined
            detailClient = undefined
            invalidate()
          },
          { once: true },
        )
      }
      await read(client, signal)
    },
    close() {
      closed = true
      detailClient = undefined
      detail = undefined
      release()
      runtime.close()
    },
  }
}

type PresentationIdentity = Pick<
  InitializeResult,
  'serverInfo' | 'session' | 'hostEpoch'
>

function managed(connection: PresentationIdentity | undefined) {
  // 版本串只提示必须核权。即使将来的目录 API 不兼容，也不能回到静态绑定。
  return connection?.serverInfo?.version?.startsWith('1+ui.')
}
export function presentationFor(connection: PresentationIdentity | undefined) {
  if (!connection || !managed(connection)) return {}
  const binding = captureHarnessReceiptBinding(connection)
  if (!page || page.identity !== JSON.stringify(binding)) {
    page?.close()
    page = createPage(binding)
  }
  return { presentation: page.source }
}
export async function readThreadPresentation(
  client: Client,
  lifetime: AbortSignal,
) {
  const { presentation } = presentationFor(client.initialization)
  if (presentation && page?.source === presentation)
    await page.borrow(client, lifetime)
}

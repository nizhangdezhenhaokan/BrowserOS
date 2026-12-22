import type { BrowserReadSelection } from '@browseros/harness-protocol/app/browser-turn'
import {
  type PluginSettings,
  PluginSettingsSchema,
} from '@browseros/harness-protocol/app/plugins'
import { sameBrowserExtraction } from './harness-browser-pending-admission'
import { browserSubmitActions } from './harness-browser-turn'
import type { ModelDirectoryClient } from './harness-model-list'
import type { HarnessReceiptBinding } from './harness-session-receipt'
import { unsupportedHarnessCapability } from './harness-subscription'
import { watchThreadConnection } from './harness-thread-watch-connection'

export type BrowserExtraction = {
  selection: Readonly<BrowserReadSelection>
  binding: HarnessReceiptBinding
  current: AbortSignal
  prepare(signal: AbortSignal): Promise<ReturnType<typeof browserSubmitActions>>
}
export type ExtractionState =
  | 'loading'
  | 'absent'
  | 'unavailable'
  | BrowserExtraction

async function read(client: ModelDirectoryClient, signal: AbortSignal) {
  const result = await client.request(
    'plugins/settings/read',
    { browserTools: true },
    { signal },
  )
  signal.throwIfAborted()
  return PluginSettingsSchema.parse(result)
}

/** 仅在显式打开提取菜单后取票。安装和观察不等同于本次提取许可。 */
export function watchBrowserExtraction(
  lifetime: AbortSignal,
  publish: (state: ExtractionState) => void,
) {
  const done = new AbortController()
  const active = AbortSignal.any([lifetime, done.signal])
  let refresh: (() => void) | undefined
  let previous: PluginSettings | undefined
  // 重连只能回到原 Host 代。同一代中，迟到的管理或工具目录不能恢复旧入口。
  function check(next: PluginSettings) {
    if (
      previous &&
      (previous.configRevision !== next.configRevision ||
        previous.revision > next.revision ||
        previous.catalogRevision > next.catalogRevision)
    )
      throw new Error('插件目录修订失效')
    previous = next
  }
  function stop(reason: 'unavailable' | 'absent') {
    if (active.aborted) return
    done.abort()
    publish(reason)
  }
  void watchThreadConnection(undefined, active, {
    method: 'service/catalog/changed',
    subscribe: (client, signal) =>
      client.request('service/catalog/watch', {}, { signal }),
    ready(client, watching, connected, binding) {
      let selection: AbortController | undefined
      let loading = false,
        dirty = false
      function invalidate() {
        selection?.abort()
        selection = undefined
      }
      function offer(extraction: BrowserReadSelection) {
        selection = new AbortController()
        const current = AbortSignal.any([selection.signal, connected])
        const frozen = Object.freeze(extraction)
        publish({
          selection: frozen,
          binding,
          current,
          async prepare(signal) {
            const request = AbortSignal.any([current, signal])
            request.throwIfAborted()
            let latest: PluginSettings
            try {
              latest = await read(client, request)
              request.throwIfAborted()
              check(latest)
            } catch (error) {
              if (!request.aborted) stop('unavailable')
              throw error
            }
            if (!sameBrowserExtraction(latest.extraction, frozen)) {
              // 即使变更提示丢失也撤下旧入口。新实例必须由用户重新选择。
              invalidate()
              apply(latest)
              throw new Error('原提取插件已失效')
            }
            return browserSubmitActions(client)
          },
        })
      }
      function apply(result: PluginSettings) {
        if (result.extraction) return offer(result.extraction)
        if (watching && result.observable) return publish('absent')
        stop('absent')
      }
      async function update() {
        if (connected.aborted) return
        invalidate()
        publish('loading')
        dirty = true
        if (loading) return
        loading = true
        try {
          while (dirty && !connected.aborted) {
            dirty = false
            const result = await read(
              client,
              AbortSignal.any([connected, AbortSignal.timeout(10000)]),
            )
            if (connected.aborted || dirty) continue
            check(result)
            apply(result)
          }
        } catch (error) {
          if (!connected.aborted)
            stop(unsupportedHarnessCapability(error) ? 'absent' : 'unavailable')
        } finally {
          loading = false
        }
      }
      refresh = () => {
        void update()
      }
      refresh()
    },
    changed() {
      refresh?.()
    },
    reconnecting() {
      refresh = undefined
      publish('loading')
    },
    unavailable() {
      stop('unavailable')
    },
  }).catch(() => stop('unavailable'))
}

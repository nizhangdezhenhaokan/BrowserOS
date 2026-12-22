import type { PluginReader } from '@browseros/harness-client-ui/services'
import type { PluginSettings } from '@browseros/harness-protocol/app/plugins'
import type { UiContributions } from '@browseros/harness-protocol/app/ui-contributions'
import type { ModelDirectoryClient } from './harness-model-list'
import { pluginActions } from './harness-plugin-mutation'
import type { HarnessReceiptBinding } from './harness-session-receipt'
import { unsupportedHarnessCapability } from './harness-subscription'
import { checkedThreadRead } from './harness-thread-watch-connection'

/** 设置修订持久化，工具目录只在同一 Host 内比较。两个快照必须属于同一次发布。 */
export function harnessPluginReader(
  client: ModelDirectoryClient,
  connected: AbortSignal,
  watching: boolean,
  binding: HarnessReceiptBinding,
): PluginReader {
  let unsupported = false
  return {
    actions: pluginActions(client, connected, binding),
    list(request) {
      return checkedThreadRead(connected, request, async (signal) => {
        if (unsupported) return null
        for (let i = 0; i < 2; i++) {
          const settings = await client
            .request('plugins/settings/read', {}, { signal })
            .catch((error: unknown) => {
              if (!unsupportedHarnessCapability(error)) throw error
              unsupported = true
              return null
            })
          if (!settings) return null
          const catalog = await client.request(
            'plugins/snapshot',
            {},
            { signal },
          )
          if (settings.catalogRevision !== catalog.catalogRevision) continue
          const presentation = settings.uiManaged
            ? await client.request('ui/contributions/read', {}, { signal })
            : undefined
          if (presentation && !sameClientModules(settings, presentation))
            continue
          const active = settings.entries.filter(
            (row) => row.side === 'host' && row.phase === 'active',
          )
          if (
            active.length !== catalog.plugins.length ||
            active.some(
              (row) =>
                !catalog.plugins.some(
                  (item) =>
                    item.pluginId === row.pluginId &&
                    item.version === row.version,
                ),
            )
          )
            break
          return {
            settings,
            plugins: catalog.plugins,
            ...(presentation && { presentation }),
            observing: watching && settings.observable,
          }
        }
        throw new Error('插件目录已变化')
      })
    },
  }
}

function sameClientModules(settings: PluginSettings, data: UiContributions) {
  const entries = settings.entries.filter((e) => e.side === 'client')
  return (
    settings.revision === data.revision &&
    settings.configRevision === data.configRevision &&
    data.observable === settings.observable &&
    entries.length === data.modules.length &&
    entries.every((e) =>
      data.modules.some(
        (m) =>
          m.pluginId === e.pluginId &&
          m.version === e.version &&
          m.generation === e.generation &&
          m.enabled === e.enabled,
      ),
    )
  )
}

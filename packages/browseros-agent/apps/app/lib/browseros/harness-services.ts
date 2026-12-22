import type { ServiceWatch } from '@browseros/harness-client-ui/services'
import { ThreadDirectoryError } from '@browseros/harness-client-ui/thread-history'
import { SERVICE_CATALOG_CHANGED } from '@browseros/harness-protocol/app/service-catalog'
import { harnessMcpReader } from './harness-mcp'
import { harnessPluginReader } from './harness-plugins'
import { harnessSkillReader } from './harness-skill'
import { watchThreadConnection } from './harness-thread-watch-connection'

/** 只有展开的原生设置持有一个连接和一个无数据提示流。换票不重放加载或发现。 */
export const watchHarnessServices: ServiceWatch = async (lifetime, events) => {
  const owner = new AbortController()
  const signal = AbortSignal.any([lifetime, owner.signal])
  try {
    await watchThreadConnection(undefined, signal, {
      method: SERVICE_CATALOG_CHANGED,
      subscribe: (client, signal) =>
        client.request('service/catalog/watch', {}, { signal }),
      ready(client, watching, connected, binding) {
        const reads = {
          plugins: harnessPluginReader(client, connected, watching, binding),
          ...(watching && {
            skills: harnessSkillReader(client, connected),
            mcp: harnessMcpReader(client, connected),
          }),
        }
        events.ready(reads)
      },
      changed: events.changed,
      unavailable() {
        owner.abort()
        events.offline('原生服务授权已失效。')
      },
      reconnecting: events.reconnecting,
    })
  } catch (error) {
    if (signal.aborted) return
    const denied = error instanceof ThreadDirectoryError
    events.offline(
      denied
        ? '当前身份未获授权、身份已变化或 Host 不支持原生服务。'
        : '无法连接原生服务。请检查 Host 或释放其他面板连接后重试。',
    )
  } finally {
    owner.abort()
  }
}

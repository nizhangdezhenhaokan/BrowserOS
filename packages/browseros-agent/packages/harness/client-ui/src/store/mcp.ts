import type {
  McpDiscoverParams,
  McpDiscoverResult,
  McpListResult,
  McpServerView,
} from '@browseros/harness-protocol/app/mcp'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import { createServiceDirectory } from './service-directory'

export interface McpReader {
  list(signal: AbortSignal): Promise<McpListResult>
  discover(
    params: McpDiscoverParams,
    signal: AbortSignal,
  ): Promise<McpDiscoverResult>
}
type View = {
  status: 'idle' | 'loading' | 'ready' | 'unavailable'
  servers: McpServerView[]
  submitting: string | null
  uncertain: boolean
}
const idle: View = {
  status: 'idle',
  servers: [],
  submitting: null,
  uncertain: false,
}

/** 观察只使快照失效。每个连接至多一项读取和一项显式发现，突发提示合并到下一次核对。 */
export function createMcpPanel() {
  const notifier = new Notifier(() => {})
  let view = idle
  function publish(part: Partial<View>) {
    view = { ...view, ...part }
    notifier.markDirty()
  }
  const { refresh, connect, current } = createServiceDirectory<
    McpListResult,
    McpReader
  >({
    reset: () => publish(idle),
    loading: () => publish({ status: 'loading', servers: [] }),
    ready: ({ servers }) => publish({ status: 'ready', servers }),
    unavailable: () => publish({ status: 'unavailable', servers: [] }),
  })
  async function discover(row: McpServerView) {
    const source = current()
    if (
      !source ||
      view.submitting ||
      !view.servers.includes(row) ||
      !row.canDiscover ||
      row.state === 'discovering'
    )
      return
    const { signal, reader } = source
    publish({ submitting: row.serverId, uncertain: false })
    try {
      await reader.discover(
        {
          serverId: row.serverId,
          serverRevision: row.serverRevision,
          expectedBatch: row.batch,
        },
        signal,
      )
    } catch {
      if (!signal.aborted) publish({ uncertain: true })
    } finally {
      if (!signal.aborted) {
        publish({ submitting: null })
        await refresh()
      }
    }
  }
  return {
    subscribe: (notify: () => void) => notifier.subscribe(notify),
    getSnapshot: () => view,
    connect,
    refresh,
    discover,
  }
}
export type McpPanelSource = ReturnType<typeof createMcpPanel>

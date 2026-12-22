import type {
  SkillListItem,
  SkillReadParams,
  SkillReadResult,
} from '@browseros/harness-protocol/app/skill'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import { createServiceDirectory } from './service-directory'

export type SkillDirectory = { catalogRevision: number; items: SkillListItem[] }
export interface SkillReader {
  list(signal: AbortSignal): Promise<SkillDirectory>
  read(locator: SkillReadParams, signal: AbortSignal): Promise<SkillReadResult>
}
type View = {
  state: 'idle' | 'loading' | 'ready' | 'unavailable'
  directory: SkillDirectory | null
  selected: SkillListItem | null
  reading: boolean
  preview: SkillReadResult | 'loading' | 'failed' | null
}
const idle: View = {
  state: 'idle',
  directory: null,
  selected: null,
  reading: false,
  preview: null,
}

/** 查看不是模型调用。提示、断线及切换文件均先撤下正文，重连永远只恢复目录。 */
export function createSkillPanel() {
  const notifier = new Notifier(() => {})
  let view = idle
  function publish(patch: Partial<View>) {
    view = { ...view, ...patch }
    notifier.markDirty()
  }
  const { connect, current, refresh } = createServiceDirectory<
    SkillDirectory,
    SkillReader
  >({
    reset: () => publish(idle),
    loading: () =>
      publish({
        state: 'loading',
        directory: null,
        selected: null,
        preview: null,
      }),
    ready: (directory) => publish({ state: 'ready', directory }),
    unavailable: () => publish({ state: 'unavailable' }),
  })
  function closePreview() {
    if (view.selected) publish({ selected: null, preview: null })
  }
  async function load(item: SkillListItem) {
    const source = current()
    const { directory } = view
    if (
      !source ||
      !directory?.items.includes(item) ||
      !item.readable ||
      view.reading
    )
      return
    const { signal, reader } = source
    // 收起或换版立即隐藏，保留在途名额至原请求结算，避免连续点击重复占用连接。
    publish({ selected: item, preview: 'loading', reading: true })
    try {
      const { skillId, digest, revision } = item
      const preview = await reader.read(
        {
          catalogRevision: directory.catalogRevision,
          skillId,
          digest,
          revision,
        },
        signal,
      )
      if (!signal.aborted && view.selected === item) publish({ preview })
    } catch {
      if (!signal.aborted && view.selected === item)
        publish({ preview: 'failed' })
    } finally {
      if (!signal.aborted) publish({ reading: false })
    }
  }
  return {
    subscribe: (notify: () => void) => notifier.subscribe(notify),
    getSnapshot: () => view,
    connect,
    load,
    closePreview,
    refresh: () => view.state !== 'loading' && refresh(),
  }
}
export type SkillPanelSource = ReturnType<typeof createSkillPanel>

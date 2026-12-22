import type { ModelListResult } from '@browseros/harness-protocol/app/model'
import {
  type ChatPresetSelection,
  type PresetListResult,
  sameChatSelection,
} from '@browseros/harness-protocol/app/preset'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { ChatRecord } from './chat-submit'

export type ModelPresets = ModelListResult & PresetListResult
export interface PresetReads {
  presets?: (signal: AbortSignal) => Promise<ModelPresets>
  applied?: (
    record: ChatRecord,
    signal: AbortSignal,
  ) => Promise<ChatPresetSelection>
}
type View = {
  available: boolean
  open: boolean
  state: 'idle' | 'loading' | 'failed' | 'ready'
  directory: ModelPresets | null
  staged: ChatPresetSelection | undefined
  applied: ChatPresetSelection | 'unavailable' | null
  blocked: boolean
}
const initial: View = {
  available: false,
  open: false,
  state: 'idle',
  directory: null,
  staged: undefined,
  applied: null,
  blocked: false,
}

/** 提取 AgentPresetSeat 的一次性暂存。消费点为本面板原请求接纳，连接重建只重新核权。 */
export function createModelPreset() {
  let view = initial
  let source: PresetReads | undefined
  let accepted: ChatRecord | undefined
  let loading: AbortController | undefined
  const notifier = new Notifier(() => {})
  function publish(patch: Partial<View>) {
    const next = { ...view, ...patch }
    next.blocked =
      !!next.staged &&
      !next.directory?.presets.some((row) =>
        sameChatSelection(row.selection, next.staged),
      )
    view = next
    notifier.markDirty()
  }
  function stop() {
    loading?.abort()
    loading = undefined
  }
  async function refresh() {
    if (loading || !source?.presets) return
    const current = source
    const record = accepted
    const owner = new AbortController()
    loading = owner
    publish({ state: 'loading', directory: null, applied: null })
    try {
      const directory = await source.presets(owner.signal)
      if (owner.signal.aborted) return
      publish({ state: 'ready', directory })
    } catch {
      if (owner.signal.aborted) return
      publish({ state: 'failed' })
    }
    // 已接纳配置可能已从可选目录撤下。独立核对持久接纳，绝不据目录反推。
    if (record && current.applied) {
      try {
        const applied = await current.applied(record, owner.signal)
        if (!owner.signal.aborted) publish({ applied })
      } catch {
        if (!owner.signal.aborted) publish({ applied: 'unavailable' })
      }
    }
    if (loading === owner) loading = undefined
  }
  function reconnect(next: PresetReads | undefined) {
    stop()
    source = next
    publish({
      available: !!source?.presets,
      state: 'idle',
      directory: null,
      applied: null,
    })
    if (view.open || view.staged) void refresh()
  }
  return {
    subscribe: (notify: () => void) => notifier.subscribe(notify),
    getSnapshot: () => view,
    connect: reconnect,
    refresh,
    toggle() {
      if (view.open) {
        stop()
        publish({
          open: false,
          state: 'idle',
          applied: null,
          directory: view.staged ? view.directory : null,
        })
        return
      }
      publish({ open: true })
      void refresh()
    },
    choose(choice?: ChatPresetSelection) {
      if (
        choice &&
        !view.directory?.presets.some((row) =>
          sameChatSelection(row.selection, choice),
        )
      )
        return
      publish({ staged: choice })
    },
    invalidate() {
      stop()
      publish({ state: 'failed', directory: null, open: true })
    },
    confirm(record: ChatRecord, mine: boolean) {
      if (mine) publish({ staged: undefined })
      if (record.receipt?.turnId === accepted?.receipt?.turnId) return
      accepted = record
      if (view.open) reconnect(source)
      else publish({ applied: null })
    },
    reset() {
      stop()
      source = undefined
      accepted = undefined
      view = initial
      notifier.markDirty()
    },
  }
}
export type ModelPreset = ReturnType<typeof createModelPreset>

import type {
  CatalogPlugin,
  PluginEnabledParams,
  PluginEntry,
  PluginSettings,
  PresentationChange,
} from '@browseros/harness-protocol/app/plugins'
import type {
  PresentationExpert,
  UiContributions,
} from '@browseros/harness-protocol/app/ui-contributions'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import { createServiceDirectory } from './service-directory'

export type PluginInventory = {
  settings: PluginSettings
  plugins: CatalogPlugin[]
  presentation?: UiContributions
  observing: boolean
}
export type PluginPending = string | null
export type PluginChange =
  | Omit<PluginEnabledParams, 'clientRequestId'>
  | Omit<PresentationChange, 'clientRequestId'>
export interface PluginActions {
  watch(notify: (pending: PluginPending) => void): () => void
  change(command: PluginChange, request: AbortSignal): Promise<string>
  check(id: string, request: AbortSignal, dismiss?: boolean): Promise<string>
  canDismiss(id: string): boolean
}
export interface PluginReader {
  actions?: PluginActions
  list(request: AbortSignal): Promise<PluginInventory | null>
}
interface View {
  status: 'idle' | 'loading' | 'ready' | 'unavailable' | 'unsupported'
  inventory: PluginInventory | null
  pending: PluginPending | undefined
  message: string
  busy: boolean
  dismiss: boolean
}
const idle: View = {
  status: 'idle',
  inventory: null,
  pending: undefined,
  message: '',
  busy: false,
  dismiss: false,
}

export function createPluginPanel() {
  const notifier = new Notifier(() => {})
  let view = idle
  function publish(part: Partial<View>) {
    view = { ...view, ...part }
    notifier.markDirty()
  }
  const {
    refresh,
    connect: attach,
    current,
  } = createServiceDirectory<PluginInventory | null, PluginReader>({
    reset: () => publish(idle),
    loading: () => publish({ status: 'loading', inventory: null }),
    ready: (inventory) =>
      publish({ status: inventory ? 'ready' : 'unsupported', inventory }),
    unavailable: () => publish({ status: 'unavailable', inventory: null }),
  })
  let unwatch: (() => void) | undefined
  function connect(reader: PluginReader | undefined) {
    if (current()?.reader === reader) return reader ? refresh() : undefined
    unwatch?.()
    unwatch = undefined
    const loading = attach(reader)
    const owner = current()
    if (owner && reader?.actions) {
      const actions = reader.actions
      unwatch = actions.watch((pending) => {
        if (!owner.signal.aborted)
          publish({
            pending,
            dismiss: !!pending && actions.canDismiss(pending),
          })
      })
    }
    return loading
  }
  async function run(
    send: (actions: PluginActions, signal: AbortSignal) => Promise<string>,
  ) {
    const owner = current()
    const actions = owner?.reader.actions
    if (!owner || !actions || view.busy || !view.inventory) return
    publish({ busy: true, message: '' })
    try {
      const message = await send(actions, owner.signal)
      const id = view.pending
      if (!owner.signal.aborted)
        publish({ message, dismiss: !!id && actions.canDismiss(id) })
    } catch {
      if (!owner.signal.aborted)
        publish({ message: '未收到确认，请核对原设置。' })
    } finally {
      if (!owner.signal.aborted) {
        publish({ busy: false })
        await refresh()
      }
    }
  }
  function toggle(row: PluginEntry) {
    const settings = view.inventory?.settings
    if (
      !settings ||
      view.pending !== null ||
      !row.canChange ||
      !settings.entries.includes(row)
    )
      return
    const { pluginId, side, version, generation } = row
    return run((actions, signal) =>
      actions.change(
        {
          pluginId,
          side,
          version,
          generation,
          configRevision: settings.configRevision,
          expectedRevision: settings.revision,
          enabled: !row.enabled,
        },
        signal,
      ),
    )
  }
  function bind(
    expert: PresentationExpert,
    entry: UiContributions['modules'][number],
  ) {
    const data = view.inventory?.presentation
    if (
      !data?.canBind ||
      view.pending !== null ||
      !data.experts.includes(expert) ||
      !data.modules.includes(entry) ||
      entry.expertId !== expert.expertId
    )
      return
    const bound = expert.bindings.some(
      (b) => b.pluginId === entry.pluginId && b.slot === entry.slot,
    )
    if (!entry.enabled && !bound) return
    const {
      pluginId,
      version,
      generation,
      expertId,
      slot,
      key,
      schemaVersion,
    } = entry
    return run((actions, signal) =>
      actions.change(
        {
          pluginId,
          version,
          generation,
          side: 'client',
          configRevision: data.configRevision,
          expectedRevision: data.revision,
          enabled: !bound,
          expertId,
          expertRevision: expert.expertRevision,
          registration: expert.registration,
          catalogRevision: data.catalogRevision,
          slot,
          key,
          schemaVersion,
        },
        signal,
      ),
    )
  }
  function check(id: string, dismiss = false) {
    if (
      !id ||
      id === 'blocked' ||
      id !== view.pending ||
      (dismiss && !view.dismiss)
    )
      return
    return run((actions, signal) => actions.check(id, signal, dismiss))
  }
  return {
    toggle,
    bind,
    check,
    subscribe: (notify: () => void) => notifier.subscribe(notify),
    getSnapshot: () => view,
    refresh,
    connect,
  }
}
export type PluginPanelSource = ReturnType<typeof createPluginPanel>

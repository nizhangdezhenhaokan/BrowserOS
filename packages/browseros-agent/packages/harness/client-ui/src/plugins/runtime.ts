import type {
  ClientPlugin,
  PresentationChoice,
  UiContributions,
} from '@browseros/harness-protocol/app/ui-contributions'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { ExpertRendererBinding } from '../views/ExpertResultPanel'
import type { ExpertTabBinding } from '../views/ExpertTabs'

export interface PresentationBindings {
  readonly tabs: readonly ExpertTabBinding[]
  readonly renderers: readonly ExpertRendererBinding[]
}
export interface PresentationSource {
  subscribe(listener: () => void): () => void
  getSnapshot(): PresentationBindings
}
export interface ClientPluginModule extends ClientPlugin {
  activate(): {
    dispose(): void
    tab?: ExpertTabBinding
    renderer?: ExpertRendererBinding
  }
}
type Active = {
  module: ClientPluginModule
  instance: ReturnType<ClientPluginModule['activate']>
  generation: string
}
const empty: PresentationBindings = Object.freeze({ tabs: [], renderers: [] })

function trusted(entry: ClientPlugin, modules: readonly ClientPluginModule[]) {
  const found = modules.filter(
    (m) => m.pluginId === entry.pluginId || m.key === entry.key,
  )
  if (found.length !== 1) return
  const [m] = found
  if (
    m &&
    m.pluginId === entry.pluginId &&
    m.version === entry.version &&
    m.key === entry.key &&
    m.slot === entry.slot &&
    m.schemaVersion === entry.schemaVersion &&
    m.apiVersion === entry.apiVersion &&
    m.apiVersion === 1 &&
    entry.schemaVersion === 1 &&
    m.expertId === entry.expertId
  )
    return m
}
function attach(
  selected: PresentationChoice,
  active: ReadonlyMap<string, Active>,
  tabs: ExpertTabBinding[],
  renderers: ExpertRendererBinding[],
) {
  const item = active.get(selected.pluginId)
  if (!item) return
  const {
    module: m,
    instance: { tab, renderer },
  } = item
  const { expertId, expertRevision } = selected
  if (
    selected.slot !== m.slot ||
    selected.key !== m.key ||
    selected.version !== m.version ||
    selected.schemaVersion !== m.schemaVersion ||
    m.expertId !== expertId
  )
    return
  if (
    m.slot === 'sidebar.expert-tabs' &&
    tab?.pluginId === m.pluginId &&
    (!tab.expertId || tab.expertId === expertId) &&
    (!tab.expertRevision || tab.expertRevision === expertRevision)
  ) {
    tabs.push({ ...tab, key: m.key, expertId, expertRevision })
  }
  if (
    m.slot === 'sidebar.expert-result' &&
    renderer?.pluginId === m.pluginId &&
    renderer.key === m.key &&
    renderer.schemaVersion === m.schemaVersion &&
    renderer.expertId === expertId &&
    (renderer.expertRevision === undefined ||
      renderer.expertRevision === expertRevision)
  ) {
    renderers.push({ ...renderer, expertRevision })
  }
}

/** 组件工厂只从 WXT 随包表选取。按同一身份和实例代复用，注册仍由各 Shell 的 SlotRegistry.activate 持有。 */
export function createClientPlugins(modules: readonly ClientPluginModule[]) {
  const changes = new Notifier(() => {})
  let installed = new Map<string, Active>()
  let view = empty
  let scope: string | undefined
  let revision = -1
  let catalog = -1
  let closed = false
  function publish(next: PresentationBindings) {
    view = next
    changes.markDirty()
  }
  function release(old: Active) {
    try {
      old.instance.dispose()
    } catch {
      /* 清理一个贡献失败不能阻止撤下其他实例。 */
    }
  }
  function clear() {
    const old = installed
    installed = new Map()
    publish(empty)
    for (const entry of [...old.values()].reverse()) release(entry)
  }
  function activate(data: UiContributions) {
    const next = new Map<string, Active>()
    for (const row of data.modules) {
      if (
        !row.enabled ||
        data.modules.filter(
          (other) => other.pluginId === row.pluginId || other.key === row.key,
        ).length !== 1
      )
        continue
      const module = trusted(row, modules)
      if (!module) continue
      try {
        const previous = installed.get(row.pluginId)
        next.set(
          row.pluginId,
          previous?.generation === row.generation && previous.module === module
            ? previous
            : {
                module,
                instance: module.activate(),
                generation: row.generation,
              },
        )
      } catch {
        /* 模块不兼容或无法激活时，只提供通用界面。 */
      }
    }
    return next
  }
  function bind(data: UiContributions, next: Map<string, Active>) {
    const tabs: ExpertTabBinding[] = []
    const renderers: ExpertRendererBinding[] = []
    for (const expert of data.experts) {
      if (
        data.experts.filter((other) => other.expertId === expert.expertId)
          .length !== 1
      )
        continue
      for (const choice of expert.bindings) {
        if (
          !choice.expertRevision ||
          choice.expertId !== expert.expertId ||
          choice.expertRevision !== expert.expertRevision ||
          expert.bindings.filter((other) => other.slot === choice.slot)
            .length !== 1
        )
          continue
        attach(choice, next, tabs, renderers)
      }
    }
    return { tabs, renderers }
  }
  function sync(identity: string, data: UiContributions) {
    if (closed) return
    if (scope !== identity) {
      clear()
      scope = identity
      revision = -1
      catalog = -1
    }
    if (data.uiContributionVersion !== 1) return clear()
    if (data.revision < revision || data.catalogRevision < catalog) return
    revision = data.revision
    catalog = data.catalogRevision
    const next = activate(data)
    const previous = installed
    installed = next
    publish(bind(data, next))
    for (const [id, item] of [...previous].reverse())
      if (next.get(id) !== item) release(item)
  }
  const source: PresentationSource = {
    subscribe: (callback) => changes.subscribe(callback),
    getSnapshot: () => view,
  }
  return {
    source,
    sync,
    clear,
    size: () => installed.size,
    close() {
      if (closed) return
      closed = true
      clear()
    },
  }
}

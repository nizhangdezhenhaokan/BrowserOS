import type {
  PluginEntry,
  PluginMutation,
  PresentationChange,
} from '@browseros/harness-protocol/app/plugins'
import type {
  ClientPlugin,
  PresentationChoice,
  PresentationExpert,
  UiContributions,
} from '@browseros/harness-protocol/app/ui-contributions'

export interface PresentationDirectory {
  read(): {
    catalogRevision: number
    experts: Omit<PresentationExpert, 'bindings'>[]
  }
  watch(wake: () => void): () => void
}
export type ClientPluginPolicy = Readonly<{
  enabled: boolean
  manage: boolean
  bind: boolean
}>

// Host 声明的是可选展示契约，不能指定扩展文件、组件或加载器。
const modules: readonly (ClientPlugin & { displayName: string })[] = [
  {
    pluginId: 'browseros.reports',
    displayName: '报告文本',
    version: '1',
    expertId: 'reports',
    slot: 'sidebar.expert-result',
    key: 'reports.text',
    schemaVersion: 1,
    apiVersion: 1,
  },
  {
    pluginId: 'browseros.support',
    displayName: '问答文本',
    version: '1',
    expertId: 'support',
    slot: 'sidebar.expert-result',
    key: 'support.answer',
    schemaVersion: 1,
    apiVersion: 1,
  },
  {
    pluginId: 'browseros.a2a',
    displayName: '专家技能标签',
    version: '1',
    expertId: 'reports',
    slot: 'sidebar.expert-tabs',
    key: 'skills',
    schemaVersion: 1,
    apiVersion: 1,
  },
]

function compatible(m: ClientPlugin, target: PresentationChoice) {
  return (
    target.slot === m.slot &&
    target.expertId === m.expertId &&
    target.key === m.key &&
    target.schemaVersion === m.schemaVersion &&
    target.pluginId === m.pluginId &&
    target.version === m.version
  )
}
export function createExpertPresentation(
  policy: ClientPluginPolicy,
  directory: PresentationDirectory | undefined,
  observable: boolean,
) {
  const installed = modules.map(({ displayName, ...m }) => ({
    displayName,
    m,
    enabled: policy.enabled,
    generation: crypto.randomUUID(),
  }))
  const selected = new Map<string, PresentationChange>()
  const find = (target: PluginMutation) =>
    installed.find(
      ({ m }) =>
        target.side === 'client' &&
        m.pluginId === target.pluginId &&
        m.version === target.version,
    )
  function permitted(command: PluginMutation) {
    const entry = find(command)
    if (!entry) return false
    return 'slot' in command
      ? policy.bind && compatible(entry.m, command)
      : policy.manage
  }
  function bindings(id: string, revision: string, registration: string) {
    const items: PresentationChoice[] = []
    for (const { m } of installed) {
      const target = selected.get(m.pluginId)
      if (
        m.expertId === id &&
        target?.expertRevision === revision &&
        target.registration === registration
      ) {
        const { apiVersion: _, ...row } = m
        items.push({ ...row, expertRevision: revision })
      }
    }
    return items
  }
  function read(configRevision: string, revision: number): UiContributions {
    const { experts, catalogRevision } = directory?.read() ?? {
      experts: [],
      catalogRevision: 0,
    }
    return {
      uiContributionVersion: 1,
      revision,
      configRevision,
      catalogRevision,
      observable,
      canBind: policy.bind,
      modules: installed.map(({ m, generation, enabled }) => ({
        ...m,
        enabled,
        generation,
      })),
      experts: experts
        .filter((e) => modules.some((m) => m.expertId === e.expertId))
        .map((e) => ({
          ...e,
          bindings: bindings(e.expertId, e.expertRevision, e.registration),
        })),
    }
  }
  function accepts(command: PluginMutation) {
    const entry = find(command)
    if (
      !entry ||
      !permitted(command) ||
      entry.generation !== command.generation
    )
      return false
    if (!('slot' in command)) return command.enabled !== entry.enabled
    const current = directory?.read()
    if (current?.catalogRevision !== command.catalogRevision) return false
    const { expertId, expertRevision, registration } = command
    if (
      !current.experts.some(
        (e) =>
          e.expertId === expertId &&
          e.expertRevision === expertRevision &&
          e.registration === registration,
      )
    )
      return false
    const bound = bindings(expertId, expertRevision, registration).some((b) =>
      compatible(entry.m, b),
    )
    return command.enabled ? entry.enabled && !bound : bound
  }
  function apply(command: PluginMutation) {
    const entry = find(command)
    if (!entry || !permitted(command)) throw new Error('展示配置不匹配')
    if ('slot' in command) {
      if (command.enabled) selected.set(command.pluginId, command)
      else selected.delete(command.pluginId)
    } else {
      entry.enabled = command.enabled
      entry.generation = crypto.randomUUID()
    }
  }
  const entries = (): PluginEntry[] =>
    installed.map(({ displayName, m, enabled, generation }) => ({
      pluginId: m.pluginId,
      displayName,
      version: m.version,
      side: 'client',
      enabled,
      generation,
      phase: 'local',
      canChange: policy.manage,
    }))
  return { read, accepts, apply, permitted, entries }
}

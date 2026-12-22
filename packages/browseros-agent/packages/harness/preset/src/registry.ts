import { isDeepStrictEqual } from 'node:util'
import type { PresetReference } from '@browseros/harness-core-api/configuration'
import {
  type AgentDefinition,
  type PresetDefinition,
  type PresetPublication,
  PresetPublicationSchema,
} from './schema'

const MAX_PROFILES = 128
const MAX_VERSIONS = 1024

function keyOf({ presetId, revision }: PresetReference) {
  return JSON.stringify([presetId, revision])
}

/** 发布校验已经复制纯 JSON；冻结后可在换版期间借用精确值。 */
function freeze<T>(data: T): T {
  if (data !== null && typeof data === 'object') {
    for (const value of Object.values(data)) freeze(value)
    Object.freeze(data)
  }
  return data
}

export interface PublishedPreset {
  readonly definition: ReadonlyData<PresetDefinition>
  /** 同一版本从当前 Profile 撤回时同步失效。 */
  readonly lifetime: AbortSignal
}

/** 暴露的纯数据快照与发布时的递归冻结一致。 */
type ReadonlyData<T> = T extends readonly (infer Item)[]
  ? readonly ReadonlyData<Item>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

interface Entry {
  readonly published: PublishedPreset
  readonly revoke: () => void
}

interface Profile {
  readonly publication: PresetPublication
  readonly agents: ReadonlyMap<string, Entry>
  readonly current: ReadonlyMap<string, Entry>
  readonly active: ReadonlyMap<string, Entry>
  readonly knownPresets: ReadonlySet<string>
  readonly knownAgents: ReadonlyMap<string, AgentDefinition>
}

function captureEntry(
  previous: Profile | undefined,
  key: string,
  definition: PresetDefinition,
): Entry {
  const current = previous?.active.get(key)
  if (current) {
    if (!isDeepStrictEqual(current.published.definition, definition))
      throw new Error('已发布 Preset 版本不能更换定义')
    return current
  }
  if (previous?.knownPresets.has(key))
    throw new Error('已撤销 Preset 版本不可再发布')
  const owner = new AbortController()
  return {
    published: Object.freeze({ definition, lifetime: owner.signal }),
    revoke: () => owner.abort(),
  }
}

/** 发布前完整构造候选快照，阶段失败不会触碰已借出的生命周期。 */
function stageProfile(
  publication: PresetPublication,
  previous?: Profile,
): Profile {
  const agents = new Map<string, Entry>()
  const active = new Map<string, Entry>()
  const knownPresets = new Set(previous?.knownPresets)
  const knownAgents = new Map(previous?.knownAgents)
  const currentPresetIds = new Set<string>()
  for (const definition of publication.agents) {
    const { agent, presetId } = definition
    const { agentDefinitionId } = agent
    if (agents.has(agentDefinitionId) || currentPresetIds.has(presetId))
      throw new Error('Preset 发布含重复的当前身份')
    currentPresetIds.add(presetId)

    const agentKey = JSON.stringify([agentDefinitionId, agent.revision])
    const knownAgent = knownAgents.get(agentKey)
    if (knownAgent && !isDeepStrictEqual(knownAgent, agent))
      throw new Error('已发布 Agent 版本不能更换定义')
    knownAgents.set(agentKey, agent)

    const key = keyOf(definition)
    const entry = captureEntry(previous, key, definition)
    knownPresets.add(key)
    agents.set(agentDefinitionId, entry)
    active.set(key, entry)
  }
  for (const definition of publication.alternatives ?? []) {
    const { agent, presetId, model } = definition
    const base = agents.get(agent.agentDefinitionId)?.published.definition
    if (
      !base ||
      agent.creation !== 'root' ||
      agent.driver !== 'native-loop' ||
      !model ||
      currentPresetIds.has(presetId) ||
      !isDeepStrictEqual(
        {
          ...definition,
          model: base.model,
          presetId: base.presetId,
          revision: base.revision,
        },
        base,
      )
    )
      throw new Error('显式 Preset 只能更换同一根 Agent 的模型引用')
    currentPresetIds.add(presetId)
    const key = keyOf(definition)
    active.set(key, captureEntry(previous, key, definition))
    knownPresets.add(key)
  }
  const current = new Map(active)
  for (const reference of publication.retained ?? []) {
    const key = keyOf(reference)
    const entry = previous?.active.get(key)
    if (!entry || active.has(key))
      throw new Error('保留版本必须来自上次发布且仅出现一次')
    active.set(key, entry)
  }
  const defaultId = publication.defaultRootAgentId
  if (
    defaultId !== null &&
    agents.get(defaultId)?.published.definition.agent.creation !== 'root'
  )
    throw new Error('Profile 默认 Agent 必须是本批发布的根定义')
  if (knownPresets.size > MAX_VERSIONS || knownAgents.size > MAX_VERSIONS)
    throw new Error('Profile 的 Preset 或 Agent 版本容量已满')
  return { publication, agents, current, active, knownPresets, knownAgents }
}

/** Host 发布 Profile 快照，版本历史阻止已撤销引用被复用。 */
export function createPresetRegistry(hostEpoch: string) {
  if (!hostEpoch.trim()) throw new Error('Preset 目录需要有效 Host')
  const profiles = new Map<string, Profile>()

  return Object.freeze({
    hostEpoch,
    publish(profileId: string, input: PresetPublication) {
      const previous = profiles.get(profileId)
      if (
        !profileId.trim() ||
        profileId.length > 128 ||
        (!previous && profiles.size >= MAX_PROFILES)
      )
        throw new Error('Preset Profile 身份或容量无效')
      const publication = freeze(PresetPublicationSchema.parse(input))
      if (previous && publication.revision <= previous.publication.revision) {
        if (isDeepStrictEqual(publication, previous.publication)) return
        throw new Error('Preset 发布版本必须递增')
      }

      // 先换整批视图，再通知撤销，监听者读不到半批结果。
      const staged = stageProfile(publication, previous)
      profiles.set(profileId, staged)
      for (const [key, entry] of previous?.active ?? []) {
        if (!staged.active.has(key)) entry.revoke()
      }
    },
    /** 显式选择失败时保留失败，省略时仅选 Profile 的明确默认值。 */
    select(
      profileId: string,
      agentDefinitionId?: string,
    ): PublishedPreset | undefined {
      const profile = profiles.get(profileId)
      const wanted =
        agentDefinitionId ?? profile?.publication.defaultRootAgentId
      return wanted == null ? undefined : profile?.agents.get(wanted)?.published
    },
    /** 只供新执行选取。保留版本仍可由 exact 解算，永不重新列入当前选项。 */
    current(profileId: string, agentDefinitionId: string) {
      const profile = profiles.get(profileId)
      return {
        revision: profile?.publication.revision ?? 0,
        entries: [...(profile?.current.values() ?? [])]
          .map((x) => x.published)
          .filter(
            (x) => x.definition.agent.agentDefinitionId === agentDefinitionId,
          ),
      }
    },
    exact(
      profileId: string,
      reference: PresetReference,
    ): PublishedPreset | undefined {
      return profiles.get(profileId)?.active.get(keyOf(reference))?.published
    },
  })
}

export type PresetRegistry = ReturnType<typeof createPresetRegistry>

import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { ModelCatalog } from '@browseros/harness-models/catalog/registry'
import type {
  PresetRegistry,
  PublishedPreset,
} from '@browseros/harness-preset/registry'
import type { ModelListResult } from '@browseros/harness-protocol/app/model'
import {
  CHAT_TURN_AGENT,
  type ChatPresetSelection,
  type PresetListResult,
  sameCatalogModel,
  sameChatSelection,
} from '@browseros/harness-protocol/app/preset'

/** 与业务执行共用模型目录，普通对话只能看见当前零工具根定义批准的精确组合。 */
function asChatSelection({
  definition,
  lifetime,
}: PublishedPreset): ChatPresetSelection | undefined {
  const { agent, presetId, revision, model } = definition
  if (
    lifetime.aborted ||
    agent.agentDefinitionId !== CHAT_TURN_AGENT ||
    agent.driver !== 'native-loop' ||
    agent.creation !== 'root' ||
    agent.tools.length ||
    agent.delegationTargets.length ||
    agent.budget.maxToolCalls !== 0 ||
    !model
  )
    return
  return {
    presetId,
    revision,
    agentDefinitionId: CHAT_TURN_AGENT,
    agentRevision: agent.revision,
    model: { ...model },
  }
}

export function selectChatPreset(
  registry: PresetRegistry,
  profileId: string,
  selection: ChatPresetSelection,
) {
  return registry
    .current(profileId, CHAT_TURN_AGENT)
    .entries.find((entry) =>
      sameChatSelection(asChatSelection(entry), selection),
    )
}

export function chatDirectory(
  registry: PresetRegistry,
  profileId: string,
  catalog: ModelListResult,
) {
  const { revision, entries } = registry.current(profileId, CHAT_TURN_AGENT)
  const selected = registry.select(profileId, CHAT_TURN_AGENT)
  const presets: PresetListResult['presets'] = []
  for (const entry of entries) {
    const selection = asChatSelection(entry)
    if (
      selection &&
      catalog.models.some((model) => sameCatalogModel(model, selection.model))
    )
      presets.push({ selection, isDefault: entry === selected })
  }
  const { catalogRevision } = catalog
  const models = catalog.models.filter((model) =>
    presets.some((row) => sameCatalogModel(row.selection.model, model)),
  )
  return {
    models: { catalogRevision, models },
    directory: { catalogRevision, presetRevision: revision, presets },
  }
}

export function bindChatDirectory(
  registry: PresetRegistry,
  catalog: ModelCatalog,
) {
  return {
    list: (principal: ExecutionPrincipal) =>
      chatDirectory(registry, principal.profileId, catalog.list(principal)),
    isCurrent(
      principal: ExecutionPrincipal,
      selection: ChatPresetSelection,
      explicit: boolean,
    ) {
      const { profileId } = principal
      const preset = selectChatPreset(registry, profileId, selection)
      return (
        !!preset &&
        (explicit || preset === registry.select(profileId, CHAT_TURN_AGENT)) &&
        !!catalog.select(principal, selection.model)
      )
    },
  }
}

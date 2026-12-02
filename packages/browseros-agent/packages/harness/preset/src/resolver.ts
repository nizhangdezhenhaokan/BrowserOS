import type { TurnConfigurationSnapshot } from '@browseros/harness-core-api/configuration'
import type { PresetRegistry, PublishedPreset } from './registry'

/** 消费已接纳版本时复核 Profile、Agent 版本及 Driver 的精确选择。 */
export function resolveFixedPreset(
  registry: PresetRegistry,
  profileId: string,
  configuration: TurnConfigurationSnapshot,
) {
  if (configuration.profileId !== profileId || !configuration.preset) return
  const entry = registry.exact(profileId, configuration.preset)
  if (!entry || entry.lifetime.aborted) return
  const { agent, model, acp } = entry.definition
  const { driver } = configuration
  if (
    agent.agentDefinitionId !== configuration.agent.agentDefinitionId ||
    agent.revision !== configuration.agent.revision ||
    agent.driver !== driver.kind ||
    (driver.kind === 'acp' &&
      (!acp ||
        acp.agentId !== driver.acp.agentId ||
        acp.revision !== driver.acp.revision)) ||
    (model &&
      (driver.model?.providerId !== model.providerId ||
        driver.model.providerRevision !== model.providerRevision ||
        driver.model.modelId !== model.modelId))
  )
    return
  return entry
}

/** Preset 可以缩小 Agent 声明的工具集合，实际装配另行与原注册求交集。 */
export function allowedPresetTools({
  tools,
  agent,
}: PublishedPreset['definition']) {
  return new Set(agent.tools.filter((name) => !tools || tools.includes(name)))
}

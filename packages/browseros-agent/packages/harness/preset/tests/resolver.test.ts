import { expect, test } from 'bun:test'
import type { TurnConfigurationSnapshot } from '@browseros/harness-core-api/configuration'
import { orchestratorDefinition } from '../src/agents/orchestrator'
import { createPresetRegistry } from '../src/registry'
import { allowedPresetTools, resolveFixedPreset } from '../src/resolver'

const model = {
  providerId: 'provider',
  providerRevision: '1',
  modelId: 'model',
}
const preset = { presetId: 'root', revision: '1' }
const definition = {
  ...preset,
  agent: orchestratorDefinition,
  model,
  tools: ['load_skill', 'act'],
}
const configuration = {
  revision: 'config',
  profileId: 'p',
  preset,
  agent: { agentDefinitionId: 'orchestrator', revision: '1' },
  driver: {
    kind: 'native-loop',
    capabilities: {
      interrupt: true,
      resume: false,
      steer: false,
      approvalBridge: false,
      contextInspection: 'full',
    },
    model,
  },
} satisfies TurnConfigurationSnapshot

test('精确解析同时核对 Profile、Agent 和模型版本，Preset 只收紧工具', () => {
  const registry = createPresetRegistry('host')
  registry.publish('p', {
    revision: 1,
    defaultRootAgentId: 'orchestrator',
    agents: [definition],
  })
  const resolve = (fixed: TurnConfigurationSnapshot) =>
    resolveFixedPreset(registry, 'p', fixed)
  expect(resolve(configuration)?.definition).toEqual(definition)
  expect([...allowedPresetTools(definition)]).toEqual(['load_skill'])
  expect(resolve({ ...configuration, profileId: 'other' })).toBeUndefined()
  expect(
    resolve({ ...configuration, preset: { ...preset, revision: 'unknown' } }),
  ).toBeUndefined()
  expect(
    resolve({
      ...configuration,
      agent: { ...configuration.agent, revision: 'new' },
    }),
  ).toBeUndefined()
  expect(
    resolve({
      ...configuration,
      driver: {
        ...configuration.driver,
        model: { ...model, providerRevision: '2' },
      },
    }),
  ).toBeUndefined()
  registry.publish('p', { revision: 2, defaultRootAgentId: null, agents: [] })
  expect(resolve(configuration)).toBeUndefined()
})

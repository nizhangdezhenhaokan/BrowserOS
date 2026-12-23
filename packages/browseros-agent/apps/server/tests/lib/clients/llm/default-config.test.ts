import { describe, expect, it } from 'bun:test'
import {
  DefaultLlmConfigError,
  loadDefaultLlmConfig,
} from '../../../../src/lib/clients/llm/default-config'
import type { FixedVllmConfig } from '../../../../src/lib/clients/llm/fixed-vllm-config'
import type { ProviderRow } from '../../../../src/lib/db/schema'

function row(overrides: Partial<ProviderRow> = {}): ProviderRow {
  return {
    id: 'custom',
    profileId: null,
    kind: 'llm',
    type: 'openai-compatible',
    name: 'Current default',
    modelId: 'qwen-plus',
    reasoningEffort: null,
    isDefault: true,
    createdAt: 1,
    updatedAt: 2,
    baseUrl: 'https://chosen-model.test/v1',
    headers: { 'X-Project': 'test' },
    supportsImages: true,
    contextWindow: 128000,
    temperature: 0.2,
    apiKey: 'chosen-key',
    accessKeyId: null,
    secretAccessKey: null,
    sessionToken: null,
    resourceName: null,
    region: null,
    reasoningSummary: null,
    workingDirectory: null,
    customConfig: null,
    ...overrides,
  }
}

const builtin: FixedVllmConfig = {
  provider: 'openai-compatible',
  providerId: 'builtin-vllm',
  model: 'builtin-model',
  baseUrl: 'http://builtin.test/v1',
  apiKey: 'builtin-key',
}

describe('default model configuration', () => {
  it('uses the selected provider and credentials, and reads changes on the next request', async () => {
    let selected = row()
    const options = {
      store: { getDefaultWithCredentials: async () => selected },
      fixedConfig: builtin,
    }
    expect(await loadDefaultLlmConfig(options)).toMatchObject({
      providerId: 'custom',
      model: 'qwen-plus',
      apiKey: 'chosen-key',
      baseUrl: 'https://chosen-model.test/v1',
      headers: { 'X-Project': 'test' },
    })
    selected = row({
      id: 'other',
      type: 'anthropic',
      modelId: 'other-model',
      apiKey: 'other-key',
    })
    expect(await loadDefaultLlmConfig(options)).toMatchObject({
      provider: 'anthropic',
      providerId: 'other',
      model: 'other-model',
      apiKey: 'other-key',
    })
  })

  it('uses the built-in only when it is the effective default in AI settings', async () => {
    for (const selected of [null, row({ type: 'browseros' })]) {
      expect(
        await loadDefaultLlmConfig({
          store: { getDefaultWithCredentials: async () => selected },
          fixedConfig: builtin,
        }),
      ).toMatchObject(builtin)
    }
  })

  it('does not silently replace a coding agent or missing configuration with another model', async () => {
    for (const selected of [null, row({ kind: 'acp', type: 'claude' })]) {
      await expect(
        loadDefaultLlmConfig({
          store: { getDefaultWithCredentials: async () => selected },
          fixedConfig: selected ? builtin : null,
        }),
      ).rejects.toBeInstanceOf(DefaultLlmConfigError)
    }
  })
})

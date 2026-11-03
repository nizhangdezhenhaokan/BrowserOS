/** 验证录制器沿用浏览器选择及固定部署优先级，不访问真实数据库或模型服务。 */
import { describe, expect, it } from 'bun:test'
import { loadBrowserModelConfiguration } from '../../../src/api/services/skill-recorder-model'
import type { ProviderRow } from '../../../src/lib/db/schema'

function provider(overrides: Partial<ProviderRow> = {}): ProviderRow {
  return {
    id: 'browser-model',
    profileId: null,
    kind: 'llm',
    type: 'openai-compatible',
    name: '自定义模型',
    modelId: 'configured-model',
    reasoningEffort: null,
    isDefault: true,
    createdAt: 1,
    updatedAt: 1,
    baseUrl: 'http://127.0.0.1:9999/v1',
    headers: { 'x-api-key': 'synthetic-header-key' },
    supportsImages: true,
    contextWindow: 64000,
    temperature: 0.3,
    apiKey: 'synthetic-browser-key',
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

function store(
  selected: ProviderRow | null,
  entries = selected ? [selected] : [],
) {
  return {
    getDefaultWithCredentials: async () => selected,
    getWithCredentials: async (id: string) =>
      entries.find((entry) => entry.id === id) ?? null,
    listLlm: async () =>
      entries.map((entry) => ({
        ...entry,
        hasApiKey: Boolean(entry.apiKey),
        hasAccessKeyId: false,
        hasSecretAccessKey: false,
        hasSessionToken: false,
      })),
  }
}

describe('录制器的浏览器模型来源', () => {
  it('未选择用户模型时使用内置模型，名称与模型一致', async () => {
    const result = await loadBrowserModelConfiguration({ store: store(null) })
    expect(result.providerName).toBe('gemma-4-31B-it')
    expect(result.config.model).toBe(result.providerName)
  })
  it('使用当前选择的完整模型配置，保留自定义认证头和免密钥端点', async () => {
    const row = provider({
      apiKey: null,
      reasoningEffort: 'high',
      supportsImages: false,
    })
    const result = await loadBrowserModelConfiguration({
      store: store(row),
      fixedConfig: null,
    })
    expect(result.providerId).toBe(row.id)
    expect(result.config.model).toBe(row.modelId)
    expect(result.config.baseUrl).toBe(row.baseUrl)
    expect(result.config.apiKey).toBe('')
    expect(result.config.headers).toEqual(row.headers)
    expect(result.config.temperature).toBe(0.3)
    expect(result.config.reasoningEffort).toBe('high')
    expect(result.config.supportsImages).toBe(false)
  })

  it('用户选择优先于内置部署；禁用内置模型时使用首个可见模型', async () => {
    const row = provider()
    const fixed = await loadBrowserModelConfiguration({
      store: store(row),
      fixedConfig: {
        provider: 'openai-compatible',
        providerId: 'fixed',
        model: 'fixed-model',
        baseUrl: 'http://127.0.0.1:9998/v1',
      },
    })
    expect(fixed.config.model).toBe(row.modelId)
    expect(fixed.config.apiKey).toBe(row.apiKey)
    const fallback = await loadBrowserModelConfiguration({
      store: store(null, [provider({ type: 'browseros', id: 'retired' }), row]),
      fixedConfig: null,
    })
    expect(fallback.providerId).toBe(row.id)
  })

  it('没有模型、选择智能体或原生协议时明确失败，不选择其他模型', async () => {
    await expect(
      loadBrowserModelConfiguration({ store: store(null), fixedConfig: null }),
    ).rejects.toMatchObject({ code: 'CONFIG_MISSING' })
    for (const row of [
      provider({ kind: 'acp', type: 'claude' }),
      provider({ type: 'anthropic' }),
      provider({ baseUrl: null }),
    ]) {
      await expect(
        loadBrowserModelConfiguration({ store: store(row), fixedConfig: null }),
      ).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
    }
  })
})

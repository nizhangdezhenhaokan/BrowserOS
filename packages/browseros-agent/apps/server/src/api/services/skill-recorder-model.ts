/** 将浏览器实际选用的模型映射为录制器配置，认证信息只通过私有进程通道传递。 */
import {
  type FixedVllmConfig,
  loadFixedVllmConfig,
} from '../../lib/clients/llm/fixed-vllm-config'
import {
  dbProviderStore,
  type ProviderStore,
} from '../../lib/providers/provider-store'

export class BrowserModelConfigError extends Error {
  constructor(
    readonly code: 'CONFIG_MISSING' | 'CONFIG_INVALID',
    message: string,
  ) {
    super(message)
    this.name = 'BrowserModelConfigError'
  }
}

export interface BrowserModelConfiguration {
  config: {
    schemaVersion: 1
    protocol: 'openai-chat-completions'
    baseUrl: string
    apiKey: string
    model: string
    requestTimeoutMs: number
    turnTimeoutMs: number
    maxToolRounds: number
    headers?: Record<string, string>
    temperature?: number
    reasoningEffort?: string
    supportsImages?: boolean
  }
  providerId: string
  providerName: string
}

const COMPATIBLE_PROVIDERS = new Set([
  'openai-compatible',
  'openai',
  'openrouter',
  'moonshot',
  'ollama',
  'lmstudio',
])
const DEFAULT_PROVIDER_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
}

/** 与浏览器聊天一样优先使用用户选择，没有选择时使用内置模型。 */
export async function loadBrowserModelConfiguration(
  options: {
    store?: Pick<
      ProviderStore,
      'getDefaultWithCredentials' | 'listLlm' | 'getWithCredentials'
    >
    fixedConfig?: FixedVllmConfig | null
  } = {},
): Promise<BrowserModelConfiguration> {
  const fixed =
    options.fixedConfig === undefined
      ? loadFixedVllmConfig()
      : options.fixedConfig
  const store = options.store ?? dbProviderStore
  let providerId: string
  let providerName: string
  let baseUrl: string
  let apiKey: string
  let model: string
  let headers: Record<string, string> | undefined
  let temperature: number | undefined
  let reasoningEffort: string | undefined
  let supportsImages = true
  let row = await store.getDefaultWithCredentials()
  if (row?.type === 'browseros') row = null
  if (!row && !fixed) {
    const first = (await store.listLlm()).find(
      (entry) => entry.type !== 'browseros',
    )
    row = first ? await store.getWithCredentials(first.id) : null
  }
  if (!row && fixed) {
    providerId = fixed.providerId
    providerName = fixed.model
    baseUrl = fixed.baseUrl
    apiKey = fixed.apiKey ?? ''
    model = fixed.model
  } else {
    if (!row)
      throw new BrowserModelConfigError(
        'CONFIG_MISSING',
        'AI 浏览器尚未配置模型，请先在浏览器设置中添加并选择模型。',
      )
    if (row.kind !== 'llm' || !COMPATIBLE_PROVIDERS.has(row.type)) {
      throw new BrowserModelConfigError(
        'CONFIG_INVALID',
        '浏览器当前选择的服务不是受支持的 OpenAI 兼容模型，请在浏览器中选择支持 Chat Completions 和工具调用的模型。',
      )
    }
    providerId = row.id
    providerName = row.name
    baseUrl = row.baseUrl?.trim() || DEFAULT_PROVIDER_URLS[row.type] || ''
    apiKey = row.apiKey?.trim() ?? ''
    model = row.modelId?.trim() ?? ''
    headers = row.headers ?? undefined
    temperature = row.temperature
    reasoningEffort = row.reasoningEffort ?? undefined
    supportsImages = row.supportsImages
    if (['openai', 'openrouter', 'moonshot'].includes(row.type) && !apiKey) {
      throw new BrowserModelConfigError(
        'CONFIG_INVALID',
        '浏览器当前模型缺少 API Key，请在浏览器模型设置中补充。',
      )
    }
  }
  if (!baseUrl || !model)
    throw new BrowserModelConfigError(
      'CONFIG_INVALID',
      '浏览器当前模型缺少服务地址或模型名称，请检查浏览器模型设置。',
    )
  return {
    providerId,
    providerName,
    config: {
      schemaVersion: 1,
      protocol: 'openai-chat-completions',
      baseUrl,
      apiKey,
      model,
      requestTimeoutMs: 120_000,
      turnTimeoutMs: 600_000,
      maxToolRounds: 20,
      headers,
      temperature,
      reasoningEffort,
      supportsImages,
    },
  }
}

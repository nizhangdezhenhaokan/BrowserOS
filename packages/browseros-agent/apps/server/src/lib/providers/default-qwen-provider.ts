import { logger } from '../logger'
import { dbProviderStore } from './provider-store'

/** 首次启动时写入的内网 Qwen Plus 提供商固定标识。 */
export const DEFAULT_QWEN_PROVIDER_ID = 'qwen-plus'

const LEGACY_QWEN_PROVIDER_ID = 'qwen3-8-flash'
const LEGACY_GEMMA_PROVIDER_ID = 'gemma-4-31b-it'

const DEFAULT_QWEN_PROVIDER = {
  id: DEFAULT_QWEN_PROVIDER_ID,
  type: 'openai-compatible',
  name: 'Qwen Plus',
  baseUrl: 'http://10.208.211.245:28070/v1',
  modelId: 'qwen-plus',
  supportsImages: false,
  contextWindow: 128000,
  temperature: 0.2,
} as const

/**
 * 仅在没有任何模型提供商的新数据库中创建 Qwen 默认项。
 * API 密钥仅从服务端环境变量读取，避免进入扩展包或前端存储。
 */
export async function seedDefaultQwenProvider(
  apiKey = process.env.BROWSEROS_VLLM_API_KEY ?? '',
): Promise<void> {
  const existingProviders = await dbProviderStore.listLlm()
  const legacyBrowserOSProvider = existingProviders.find(
    (provider) => provider.id === 'browseros' && provider.type === 'browseros',
  )
  const existingDefaultProvider = existingProviders.find(
    (provider) => provider.id === DEFAULT_QWEN_PROVIDER_ID,
  )
  const legacyQwenProvider = existingProviders.find(
    (provider) => provider.id === LEGACY_QWEN_PROVIDER_ID,
  )
  const legacyGemmaProvider = existingProviders.find(
    (provider) => provider.id === LEGACY_GEMMA_PROVIDER_ID,
  )

  // 用户已有自定义模型时不覆盖选择；仅新数据库和旧 BrowserOS 托管项需要迁移。
  if (
    existingProviders.length > 0 &&
    !legacyBrowserOSProvider &&
    !legacyQwenProvider &&
    !legacyGemmaProvider
  )
    return

  if (!apiKey) {
    logger.warn(
      'Skipped Qwen Plus default provider initialization: API key is missing',
      {
        providerId: DEFAULT_QWEN_PROVIDER_ID,
        modelId: DEFAULT_QWEN_PROVIDER.modelId,
      },
    )
    return
  }

  const defaultProvider =
    existingDefaultProvider ??
    (await dbProviderStore.insertIfAbsent({
      ...DEFAULT_QWEN_PROVIDER,
      apiKey,
    }))
  if (!defaultProvider) return

  const defaultSet = await dbProviderStore.setDefault(defaultProvider.id)
  if (!defaultSet) {
    throw new Error(
      `Qwen Plus default provider could not be selected: providerId=${defaultProvider.id}`,
    )
  }

  if (legacyBrowserOSProvider) {
    await dbProviderStore.remove(legacyBrowserOSProvider.id)
  }
  if (legacyQwenProvider) {
    await dbProviderStore.remove(legacyQwenProvider.id)
  }
  if (legacyGemmaProvider) {
    await dbProviderStore.remove(legacyGemmaProvider.id)
  }

  logger.info('Initialized Qwen Plus default provider', {
    providerId: defaultProvider.id,
    modelId: defaultProvider.modelId,
    baseUrl: defaultProvider.baseUrl,
    migratedLegacyBrowserOSProvider: Boolean(legacyBrowserOSProvider),
    migratedLegacyQwenProvider: Boolean(legacyQwenProvider),
    migratedLegacyGemmaProvider: Boolean(legacyGemmaProvider),
  })
}

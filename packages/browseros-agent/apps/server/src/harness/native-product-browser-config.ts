import { createHash } from 'node:crypto'
import { credentialRef } from '@browseros/harness-credentials/api'
import { createLaunchEnvCredentialSource } from '@browseros/harness-credentials/launch-env'
import {
  createDeepSeekV41FlashInputEstimator,
  DEEPSEEK_V41_FLASH_MODEL_ID,
  DEEPSEEK_V41_FLASH_PROMPT_REVISION,
} from '@browseros/harness-models/deepseek-input-estimate'
import {
  deepSeekChatCompletionsEndpoint,
  isDeepSeekApiKey,
} from '@browseros/harness-models/service'
import type { NativeProductBrowserOptions } from './native-product-browser'

const apiKeyEnv = 'HARNESS_NATIVE_BROWSER_API_KEY'
const providerId = 'native-deepseek'
const adapterRevision = '1'
const maxRequestBytes = 65_536

/** 只消费可信进程继承的固定路由。模型、适配器和计量版本由本入口绑定。 */
export async function readNativeProductBrowserOptions(
  environment: Readonly<Record<string, string | undefined>>,
): Promise<NativeProductBrowserOptions | undefined> {
  const enabled = environment.HARNESS_NATIVE_BROWSER_PRESET
  if (enabled === undefined || enabled === '0') return undefined
  if (enabled !== '1') throw new Error('Native Browser Preset 启用值无效')

  const promptRevision = environment.HARNESS_NATIVE_BROWSER_PROMPT_REVISION
  if (promptRevision !== DEEPSEEK_V41_FLASH_PROMPT_REVISION)
    throw new Error('Native Browser Preset 需要确认固定模板版本')

  const baseURL = environment.HARNESS_NATIVE_BROWSER_BASE_URL
  if (!baseURL || baseURL.length > 2048)
    throw new Error('Native Browser Preset 需要有效的部署地址')
  const endpoint = deepSeekChatCompletionsEndpoint(baseURL)
  // 端点变化生成新 Provider 版本。凭据材料不参与版本、目录或日志。
  const providerRevision = `v1-${createHash('sha256').update(endpoint).digest('hex')}`
  const credential = credentialRef(apiKeyEnv)
  const credentialSource = createLaunchEnvCredentialSource(
    [apiKeyEnv],
    environment,
  )
  const material = await credentialSource(
    credential,
    new AbortController().signal,
  )
  if (!isDeepSeekApiKey(material?.key))
    throw new Error('Native Browser Preset 启动凭据缺失或无效')

  const modelId = DEEPSEEK_V41_FLASH_MODEL_ID
  return {
    provider: {
      providerId,
      providerRevision,
      baseURL,
      adapterRevision,
      maxRequestBytes,
      maxStreamBytes: 65_536,
      maxParts: 16,
      idleTimeoutMs: 10_000,
    },
    model: {
      modelId,
      displayName: 'DeepSeek V4.1 Flash',
      contextWindowTokens: 32_768,
      maxOutputTokens: 256,
    },
    credentialRef: credential,
    credentialSource,
    estimateTokens: createDeepSeekV41FlashInputEstimator({
      model: { providerId, providerRevision, modelId },
      adapterRevision,
      maxRequestBytes,
      promptRevision,
    }),
  }
}

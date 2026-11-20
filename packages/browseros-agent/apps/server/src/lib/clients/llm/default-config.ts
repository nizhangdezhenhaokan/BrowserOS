import type { LLMConfig } from '@browseros/shared/schemas/llm'
import { providerRowToLlmConfig } from '../../providers/provider-llm-config'
import {
  dbProviderStore,
  type ProviderStore,
} from '../../providers/provider-store'
import { resolveLLMConfig } from './config'
import { type FixedVllmConfig, loadFixedVllmConfig } from './fixed-vllm-config'
import type { ResolvedLLMConfig } from './types'

export class DefaultLlmConfigError extends Error {
  override name = 'DefaultLlmConfigError'
}

/** 每次读取 AI 设置中的默认项；无自定义默认项时，与设置页一样使用内置模型。 */
export async function loadDefaultLlmConfig(
  options: {
    browserosId?: string
    store?: Pick<ProviderStore, 'getDefaultWithCredentials'>
    fixedConfig?: FixedVllmConfig | null
  } = {},
): Promise<ResolvedLLMConfig> {
  const store = options.store ?? dbProviderStore
  const row = await store.getDefaultWithCredentials()
  let config: LLMConfig
  if (row && row.type !== 'browseros') {
    if (row.kind !== 'llm') {
      throw new DefaultLlmConfigError(
        'Default provider is not a language model',
      )
    }
    config = providerRowToLlmConfig(row)
  } else {
    const builtin =
      options.fixedConfig === undefined
        ? loadFixedVllmConfig()
        : options.fixedConfig
    if (!builtin) throw new DefaultLlmConfigError('No default model configured')
    config = builtin
  }
  // OAuth 等提供商沿用现有认证解析，不能把公用列表中的脱敏字段用于调用。
  return resolveLLMConfig(config, options.browserosId)
}

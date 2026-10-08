import { logger } from '../logger'
import { dbProviderStore } from './provider-store'

const RETIRED_PROVIDER_ID = 'qwen-plus'
const RETIRED_PROVIDER_BASE_URL = 'http://10.208.211.245:28070/v1'

/** Removes the previously auto-created provider without touching user configs. */
export async function removeRetiredAutoConfiguredProvider(): Promise<void> {
  const provider = await dbProviderStore.get(RETIRED_PROVIDER_ID)
  if (
    provider?.type !== 'openai-compatible' ||
    provider.baseUrl !== RETIRED_PROVIDER_BASE_URL ||
    provider.modelId !== RETIRED_PROVIDER_ID
  ) {
    return
  }

  await dbProviderStore.remove(provider.id)
  logger.info('Removed retired auto-configured model provider', {
    providerId: provider.id,
  })
}

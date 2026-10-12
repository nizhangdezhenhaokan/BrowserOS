import { storage } from '@wxt-dev/storage'
import { getBrowserOSAdapter } from '@/lib/browseros/adapter'
import { BROWSEROS_PREFS } from '@/lib/browseros/prefs'
import {
  migrateLlmProvidersToV3,
  normalizeProviderNames,
} from './provider-name-normalization'
import { dropRemovedProviderConfigs } from './removed-provider-types'
import type { LlmProviderConfig, LlmProvidersBackup } from './types'

export const providersStorage = storage.defineItem<LlmProviderConfig[]>(
  'local:llm-providers',
  {
    version: 5,
    migrations: {
      2: (
        providers: LlmProviderConfig[] | null,
      ): LlmProviderConfig[] | null => {
        if (!providers) return providers
        return providers.map((provider) => {
          if (provider.id === 'browseros' && provider.type === 'browseros') {
            return { ...provider, contextWindow: 200000 }
          }
          return provider
        })
      },
      3: (
        providers: LlmProviderConfig[] | null,
      ): LlmProviderConfig[] | null => {
        return migrateLlmProvidersToV3(providers)
      },
      4: dropRemovedProviderConfigs,
      5: dropRemovedProviderConfigs,
    },
  },
)

async function backupToBrowserOS(backup: LlmProvidersBackup): Promise<void> {
  const adapter = getBrowserOSAdapter()
  await adapter.setPref(BROWSEROS_PREFS.PROVIDERS, JSON.stringify(backup))
}

export function setupLlmProvidersBackupToBrowserOS(
  onError: (error: unknown) => void = () => undefined,
): () => void {
  let active = true
  const unsubscribe = providersStorage.watch((providers) => {
    if (!active || !providers) return
    void (async () => {
      const defaultProviderId = await defaultProviderIdStorage.getValue()
      if (!active) return
      await backupToBrowserOS({ defaultProviderId, providers })
    })().catch((error) => {
      try {
        onError(error)
      } catch {}
    })
  })
  return () => {
    active = false
    unsubscribe()
  }
}

export async function loadProviders(): Promise<LlmProviderConfig[]> {
  const providers = (await providersStorage.getValue()) || []
  const supportedProviders = dropRemovedProviderConfigs(providers) ?? []
  const normalizedProviders = normalizeProviderNames(supportedProviders)

  if (
    supportedProviders.length !== providers.length ||
    normalizedProviders.some(
      (provider, index) => provider !== supportedProviders[index],
    )
  ) {
    await providersStorage.setValue(normalizedProviders)
  }

  return normalizedProviders
}

export const defaultProviderIdStorage = storage.defineItem<string>(
  'local:default-provider-id',
  {
    fallback: '',
  },
)

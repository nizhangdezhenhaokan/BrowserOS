import { beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import {
  migrateLlmProvidersToV3,
  normalizeProviderNames,
} from './provider-name-normalization'
import { resolveDefaultProviderId } from './provider-selection'
import type { LlmProviderConfig } from './types'

const storageValues = new Map<string, unknown>()
const migratedStorageKeys = new Set<string>()
const storageWatchers = new Map<string, (value: unknown) => void>()
const storageReadErrors = new Map<string, Error>()
const setPref = mock(async (_key: string, _value: string) => {})

interface MockStorageOptions<T> {
  fallback?: T
  migrations?: Record<number, (value: T | null) => T | null>
}

mock.module('@wxt-dev/storage', () => ({
  storage: {
    defineItem: <T>(key: string, options?: MockStorageOptions<T>) => ({
      getValue: async () => {
        const error = storageReadErrors.get(key)
        if (error) throw error
        let value = storageValues.has(key)
          ? (storageValues.get(key) as T | null)
          : (options?.fallback ?? null)
        if (!migratedStorageKeys.has(key) && options?.migrations) {
          const versions = Object.keys(options.migrations)
            .map(Number)
            .sort((a, b) => a - b)
          for (const version of versions) {
            value = options.migrations[version](value)
          }
          storageValues.set(key, value)
          migratedStorageKeys.add(key)
        }
        return value
      },
      setValue: async (value: T) => {
        storageValues.set(key, value)
        migratedStorageKeys.add(key)
      },
      watch: (callback: (value: unknown) => void) => {
        storageWatchers.set(key, callback)
        return () => {
          storageWatchers.delete(key)
        }
      },
    }),
  },
}))

mock.module('@/lib/auth/sessionStorage', () => ({
  sessionStorage: { getValue: async () => null },
}))

mock.module('@/lib/browseros/adapter', () => ({
  getBrowserOSAdapter: () => ({ setPref }),
}))

mock.module('@/lib/browseros/prefs', () => ({
  BROWSEROS_PREFS: { PROVIDERS: 'browseros.providers' },
}))

let loadProviders: typeof import('./storage').loadProviders
let providersStorage: typeof import('./storage').providersStorage
let setupBackup: typeof import('./storage').setupLlmProvidersBackupToBrowserOS

beforeAll(async () => {
  ;({
    loadProviders,
    providersStorage,
    setupLlmProvidersBackupToBrowserOS: setupBackup,
  } = await import('./storage'))
})

beforeEach(() => {
  storageValues.clear()
  migratedStorageKeys.clear()
  storageWatchers.clear()
  storageReadErrors.clear()
  setPref.mockClear()
})

function providerConfig(
  overrides: Partial<LlmProviderConfig> & Pick<LlmProviderConfig, 'id'>,
): LlmProviderConfig {
  return {
    type: 'openai',
    name: 'OpenAI',
    modelId: 'gpt-5',
    supportsImages: true,
    contextWindow: 400000,
    temperature: 0.2,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

describe('provider backup subscription', () => {
  it('handles a rejected default-provider read', async () => {
    const error = new Error('The browser is shutting down.')
    storageReadErrors.set('local:default-provider-id', error)
    const reported = Promise.withResolvers<unknown>()
    const unsubscribe = setupBackup(reported.resolve)

    storageWatchers.get('local:llm-providers')?.([
      providerConfig({ id: 'provider' }),
    ])

    expect(await reported.promise).toBe(error)
    expect(setPref).not.toHaveBeenCalled()
    unsubscribe()
  })

  it('handles a rejected BrowserOS preference write', async () => {
    const error = new Error('Preference write failed')
    setPref.mockRejectedValueOnce(error)
    const reported = Promise.withResolvers<unknown>()
    const unsubscribe = setupBackup(reported.resolve)

    storageWatchers.get('local:llm-providers')?.([
      providerConfig({ id: 'provider' }),
    ])

    expect(await reported.promise).toBe(error)
    unsubscribe()
  })

  it('does not write a backup after unsubscribing during a pending read', async () => {
    const watcherDone = Promise.withResolvers<void>()
    const unsubscribe = setupBackup(() => {})
    storageValues.set('local:default-provider-id', 'provider')
    storageWatchers.get('local:llm-providers')?.([
      providerConfig({ id: 'provider' }),
    ])

    unsubscribe()
    queueMicrotask(watcherDone.resolve)
    await watcherDone.promise

    expect(setPref).not.toHaveBeenCalled()
    expect(storageWatchers.has('local:llm-providers')).toBe(false)
  })
})

describe('normalizeProviderNames', () => {
  it('normalizes legacy ChatGPT display names', () => {
    const providers = normalizeProviderNames([
      providerConfig({
        id: 'chatgpt-pro-1',
        type: 'chatgpt-pro',
        name: 'ChatGPT Plus/Pro',
      }),
      providerConfig({
        id: 'chatgpt-pro-2',
        type: 'chatgpt-pro',
        name: 'ChatGPT Plus/Pro (user@example.com)',
      }),
    ])

    expect(providers.map((provider) => provider.name)).toEqual([
      'ChatGPT',
      'ChatGPT',
    ])
  })

  it('preserves custom ChatGPT provider names', () => {
    const providers = normalizeProviderNames([
      providerConfig({
        id: 'chatgpt-pro-custom',
        type: 'chatgpt-pro',
        name: 'Work ChatGPT',
      }),
      providerConfig({
        id: 'chatgpt-pro-parenthetical-custom',
        type: 'chatgpt-pro',
        name: 'ChatGPT Plus/Pro (Work)',
      }),
    ])

    expect(providers.map((provider) => provider.name)).toEqual([
      'Work ChatGPT',
      'ChatGPT Plus/Pro (Work)',
    ])
  })
})

describe('migrateLlmProvidersToV3', () => {
  it('migrates legacy ChatGPT display names for direct storage reads', () => {
    const providers = migrateLlmProvidersToV3([
      providerConfig({
        id: 'chatgpt-pro-1',
        type: 'chatgpt-pro',
        name: 'ChatGPT Plus/Pro (user@example.com)',
      }),
    ])

    expect(providers?.map((provider) => provider.name)).toEqual(['ChatGPT'])
  })
})

describe('loadProviders', () => {
  it('migrates an old Remote Hermes config before direct storage reads', async () => {
    const openAI = providerConfig({ id: 'openai-1' })
    const remoteHermes = providerConfig({
      id: 'remote-hermes-1',
      type: 'remote-hermes' as LlmProviderConfig['type'],
      name: 'Remote Hermes',
    })
    storageValues.set('local:llm-providers', [remoteHermes, openAI])

    const providers = await providersStorage.getValue()

    expect(providers).toEqual([openAI])
    expect(resolveDefaultProviderId(providers ?? [], remoteHermes.id)).toBe(
      openAI.id,
    )
  })

  it('removes legacy ACP providers from LLM storage', async () => {
    const openAI = providerConfig({ id: 'openai-1' })
    const legacyProviders = ['claude-code', 'codex', 'acp-custom'].map((type) =>
      providerConfig({
        id: `${type}-1`,
        type: type as LlmProviderConfig['type'],
        name: type,
      }),
    )
    storageValues.set('local:llm-providers', [...legacyProviders, openAI])

    expect(await providersStorage.getValue()).toEqual([openAI])
  })

  it('drops an old Remote Hermes config and falls back from its default id', async () => {
    const openAI = providerConfig({ id: 'openai-1' })
    const remoteHermes = providerConfig({
      id: 'remote-hermes-1',
      type: 'remote-hermes' as LlmProviderConfig['type'],
      name: 'Remote Hermes',
    })
    await providersStorage.setValue([remoteHermes, openAI])

    const providers = await loadProviders()

    expect(providers).toEqual([openAI])
    expect(await providersStorage.getValue()).toEqual([openAI])
    expect(resolveDefaultProviderId(providers, remoteHermes.id)).toBe(openAI.id)
  })
})

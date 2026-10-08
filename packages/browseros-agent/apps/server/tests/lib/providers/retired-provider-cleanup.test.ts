import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, initializeDb } from '../../../src/lib/db'
import { dbProviderStore } from '../../../src/lib/providers/provider-store'
import { removeRetiredAutoConfiguredProvider } from '../../../src/lib/providers/retired-provider-cleanup'

describe('removeRetiredAutoConfiguredProvider', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    closeDb()
    Bun.gc(true)
    await Promise.all(
      tempDirs.map((dir) =>
        rm(dir, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        }),
      ),
    )
    tempDirs.length = 0
  })

  function useEmptyDatabase(): void {
    const dir = mkdtempSync(join(tmpdir(), 'browseros-provider-cleanup-'))
    tempDirs.push(dir)
    initializeDb({ dbPath: join(dir, 'db', 'browseros.sqlite') })
  }

  test('removes the retired auto-configured provider', async () => {
    useEmptyDatabase()
    await dbProviderStore.upsert({
      id: 'qwen-plus',
      type: 'openai-compatible',
      name: 'Qwen Plus',
      baseUrl: 'http://10.208.211.245:28070/v1',
      modelId: 'qwen-plus',
      contextWindow: 128000,
      apiKey: 'old-key',
    })
    await dbProviderStore.setDefault('qwen-plus')

    await removeRetiredAutoConfiguredProvider()

    expect(await dbProviderStore.get('qwen-plus')).toBeNull()
    expect(await dbProviderStore.getDefault()).toBeNull()
  })

  test('preserves a user-configured Qwen Plus endpoint', async () => {
    useEmptyDatabase()
    await dbProviderStore.upsert({
      id: 'qwen-plus',
      type: 'openai-compatible',
      name: 'Qwen Plus',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      modelId: 'qwen-plus',
      contextWindow: 128000,
      apiKey: 'user-key',
    })

    await removeRetiredAutoConfiguredProvider()

    expect(await dbProviderStore.get('qwen-plus')).not.toBeNull()
  })
})

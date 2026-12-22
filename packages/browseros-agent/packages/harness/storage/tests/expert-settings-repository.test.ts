import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { AgentExpertSetting } from '@browseros/harness-protocol/app/agent'
import { createSqliteStorage } from '../src/create-sqlite-storage'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from './fixtures/core-sqlite-harness'

const original = {
  expertId: 'reports',
  configRevision: 'launch-1',
  revision: 0,
  enabled: true,
}

test('专家设置按原配置、主体和 Profile 隔离，比较写入只成功一次，重启恢复且不能跨域使用范围', () =>
  withSqliteFile(async (path) => {
    const epoch = 'settings'
    const open = (host: string) =>
      createSqliteStorage({
        ...sqliteOptions(path, host),
        resolveAccess: async (input) =>
          input.authorization.scopeId === 'ordinary'
            ? { type: 'profile' }
            : { type: 'expert-settings' },
      })
    const { owner, persistence } = await open(epoch)
    const read = scope(epoch, 'read')
    const write = scope(epoch, 'write')
    const get = (principal = read.principal, key = original) =>
      persistence.read({ ...read, principal }, async (view) => {
        assert(view.expertSettings)
        return view.expertSettings.read(key)
      })
    const replace = (previous: AgentExpertSetting) =>
      persistence.write(write, async (tx) => {
        assert(tx.writeExpertSettings)
        const value = await tx.writeExpertSettings.set(
          previous,
          !previous.enabled,
        )
        return { action: value ? 'commit' : 'rollback', value }
      })
    const disabled = { ...original, revision: 1, enabled: false }
    try {
      expect(await get()).toEqual(original)
      const results = await Promise.all([replace(original), replace(original)])
      expect(results.map((result) => result.status).sort()).toEqual([
        'committed',
        'rolled-back',
      ])
      expect(await get()).toEqual(disabled)
      expect(await get({ ...read.principal, profileId: 'other' })).toEqual(
        original,
      )
      expect(await get({ ...read.principal, subjectId: 'other' })).toEqual(
        original,
      )
      const newConfig = { ...original, configRevision: 'launch-2' }
      expect(await get(read.principal, newConfig)).toEqual(newConfig)
      expect((await replace({ ...disabled, revision: 3 })).status).toBe(
        'rolled-back',
      )
      expect((await replace({ ...disabled, enabled: true })).status).toBe(
        'rolled-back',
      )
      await expect(
        persistence.read(read, (view) => view.threads.read('private')),
      ).rejects.toThrow('授权范围')
      await persistence.read(
        {
          ...read,
          authorization: { ...read.authorization, scopeId: 'ordinary' },
        },
        async (view) => {
          expect(view.expertSettings).toBeUndefined()
        },
      )
      const result = await persistence.write(write, async (tx) => {
        assert(tx.writeExpertSettings)
        await tx.writeExpertSettings.set(disabled, true)
        return {
          action: 'commit',
          value: true,
          checkCommit: () => ({ value: false }),
        }
      })
      expect(result.status).toBe('rolled-back')
      expect(await get()).toEqual(disabled)
    } finally {
      await owner.close()
    }
    const second = await open('successor')
    try {
      const value = await second.persistence.read(
        scope('successor', 'read'),
        async (view) => {
          assert(view.expertSettings)
          return view.expertSettings.read(original)
        },
      )
      expect(value).toEqual(disabled)
    } finally {
      await second.owner.close()
    }
  }))

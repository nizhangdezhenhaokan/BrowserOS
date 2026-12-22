import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { refreshAuthorization } from '../../../../../apps/server/src/harness/native-expert-refresh'
import {
  settingsReadAuthorization,
  settingsWriteAuthorization,
} from '../../../../../apps/server/src/harness/native-expert-settings'
import { createNativeProductOptions } from '../../../../../apps/server/src/harness/native-product-bootstrap'
import { directoryAuthorization } from '../../../../../apps/server/src/harness/native-product-experts'
import {
  caller,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { expertId } from '../fixtures/expert-catalog'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const principal = caller('fixture').principal
const access = {
  directory: { principal, authorization: directoryAuthorization },
  settings: { principal, authorization: settingsReadAuthorization },
  write: { principal, authorization: settingsWriteAuthorization },
}
const refresh = { principal, authorization: refreshAuthorization }

// 使用同一个 SQLite owner，只改变事务返回方式。真实写回调严格执行至多一次。
test.each([
  'lost',
  'indeterminate',
  'failed',
  'unreadable',
  'mismatched',
] as const)(
  '启停提交 %s 时并发观察等候落库，原配置回读不重发，无法核对时旧目录停止交付',
  (mode) =>
    withSqliteFile(async (path) => {
      await using server = await startNativeExpertFixture(principal)
      const { bootstrap, expertDiscovery } = createNativeProductOptions(
        {
          database: path,
          extensionId: 'a'.repeat(32),
          identity: {
            browserEpoch: crypto.randomUUID(),
            launchId: crypto.randomUUID(),
            profileBinding: principal,
          },
        },
        undefined,
        await server.options(),
      )
      assert(expertDiscovery?.experts.restoreSettings)
      const { experts, settings } = expertDiscovery
      const { persistence, owner } = await createSqliteStorage({
        ...sqliteOptions(path, bootstrap.hostEpoch),
        resolveAccess: bootstrap.storage.resolveAccess,
      })
      const lifetime = new AbortController()
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      let reads = 0
      let writes = 0
      const fault: HarnessPersistence = {
        read: async (scope, work, options) => {
          reads++
          if (mode === 'unreadable' && writes) throw new Error('模拟回读失败')
          return persistence.read(
            scope,
            async (view) => {
              if (!writes || mode !== 'mismatched') return work(view)
              const reader = view.expertSettings
              assert(reader)
              return work({
                ...view,
                expertSettings: {
                  read: async (key) => ({
                    ...(await reader.read(key)),
                    configRevision: 'another-config',
                  }),
                },
              })
            },
            options,
          )
        },
        write: async (...args) => {
          writes++
          started.resolve()
          await resume.promise
          if (mode === 'failed')
            return { status: 'failed', cause: '未取得写入资格' }
          const actual = await persistence.write(...args)
          assert.equal(actual.status, 'committed')
          if (mode === 'lost') throw new Error('模拟提交后丢失返回值')
          return { status: 'indeterminate', cause: '提交结果未知' }
        },
      }
      try {
        await expertDiscovery.experts.restoreSettings(fault)
        expertDiscovery.start(lifetime.signal)
        await experts.drain()
        const read = await settings.read(access)
        assert(read.ok)
        const previous = experts.readDirectory(access.directory)
        expect(previous.experts).toHaveLength(1)
        const target = {
          expertId,
          configRevision: 'v1',
          expectedRevision: 0,
          enabled: false,
          afterDiscoveryId: read.value.data.discoveryId,
        }
        for (const grant of [
          { directory: access.settings },
          { write: refresh },
          { settings: access.directory },
          {
            write: {
              ...access.write,
              principal: { ...principal, profileId: 'other' },
            },
          },
        ])
          expect(
            await settings.set({ ...access, ...grant }, target),
          ).toMatchObject({
            ok: false,
            error: { data: { code: 'PERMISSION_DENIED' } },
          })
        expect(writes).toBe(0)
        const first = settings.set(access, target)
        await started.promise
        const duplicate = settings.set(access, target)
        const observation = expertDiscovery.observeBatch(
          access.directory,
          () => {},
        )
        const concurrent = settings.read(access)
        expect(read.value.canDeliver()).toBe(false)
        expect(
          expertDiscovery.refresh(
            { read: access.directory, write: refresh },
            target.afterDiscoveryId,
          ),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        expect(
          await settings.set(access, { ...target, configRevision: 'v2' }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        resume.resolve()
        const [result, repeat, watch, current] = await Promise.all([
          first,
          duplicate,
          observation,
          concurrent,
        ])
        expect(repeat).toEqual(result)
        expect(writes).toBe(1)
        expect(reads).toBe(mode === 'failed' ? 1 : 2)
        expect(previous.canDeliver()).toBe(mode === 'failed')
        expect(read.value.canDeliver()).toBe(mode === 'failed')
        if (mode === 'unreadable' || mode === 'mismatched') {
          expect(result).toMatchObject({
            ok: false,
            error: { data: { code: 'RESULT_INDETERMINATE' } },
          })
          expect(watch).toBeNull()
          expect(current.ok).toBe(false)
          expect((await settings.set(access, target)).ok).toBe(false)
          expect(experts.readDirectory(access.directory).experts).toEqual([])
        } else if (mode === 'failed') {
          expect(result).toMatchObject({
            ok: false,
            error: { data: { code: 'HOST_UNAVAILABLE' } },
          })
          expect(watch?.data.discoveryId).toBe(target.afterDiscoveryId)
          expect(current).toEqual(
            expect.objectContaining({
              ok: true,
              value: expect.objectContaining({ data: read.value.data }),
            }),
          )
        } else {
          assert(result.ok && current.ok)
          expect(result.value).toMatchObject({ revision: 1, enabled: false })
          expect(watch?.data.discoveryId).toBe(result.value.discoveryId)
          expect(current.value.data.discoveryId).toBe(result.value.discoveryId)
          expect(current.value.data.items[0]).toMatchObject({
            revision: 1,
            enabled: false,
          })
          expect(experts.readDirectory(access.directory).experts).toEqual([])
          const enable = {
            ...target,
            afterDiscoveryId: result.value.discoveryId,
            enabled: true,
            expectedRevision: 1,
          }
          for (const grant of [{}, { refresh: access.write }]) {
            expect(
              await settings.set({ ...access, ...grant }, enable),
            ).toMatchObject({
              ok: false,
              error: { data: { code: 'PERMISSION_DENIED' } },
            })
          }
        }
        expect(writes).toBe(1)
        server.assertDiscoveredOnce()
      } finally {
        resume.resolve()
        lifetime.abort()
        experts.stop()
        await experts.drain()
        await owner.close()
      }
      using db = new Database(path, { readonly: true })
      expect(
        db
          .query('SELECT enabled, revision FROM harness_expert_settings')
          .values(),
      ).toEqual(mode === 'failed' ? [] : [[0, 1]])
    }),
  10000,
)

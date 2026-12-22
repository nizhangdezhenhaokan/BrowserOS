import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { refreshAuthorization } from '../../../../../apps/server/src/harness/native-expert-refresh'
import {
  candidateAuthorization,
  registrationReadAuthorization,
  registrationWriteAuthorization,
} from '../../../../../apps/server/src/harness/native-expert-registration'
import {
  settingsReadAuthorization,
  settingsWriteAuthorization,
} from '../../../../../apps/server/src/harness/native-expert-settings'
import {
  registrationListAuthorization,
  unregistrationReadAuthorization,
  unregistrationWriteAuthorization,
} from '../../../../../apps/server/src/harness/native-expert-unregistration'
import { directoryAuthorization } from '../../../../../apps/server/src/harness/native-product-experts'
import { sqliteOptions, withSqliteFile } from '../fixtures/core-sqlite-harness'
import {
  prepare,
  profileBinding as principal,
} from '../fixtures/native-expert-host'
import { startNativeExpertFixture } from '../fixtures/native-product-experts'

const access = {
  directory: { principal, authorization: directoryAuthorization },
  candidates: { principal, authorization: candidateAuthorization },
  receipt: { principal, authorization: registrationReadAuthorization },
  write: { principal, authorization: registrationWriteAuthorization },
  refresh: { principal, authorization: refreshAuthorization },
}

const removalAccess = {
  directory: access.directory,
  settings: { principal, authorization: settingsReadAuthorization },
  registrations: { principal, authorization: registrationListAuthorization },
  receipt: { principal, authorization: unregistrationReadAuthorization },
  write: { principal, authorization: unregistrationWriteAuthorization },
}

test.each([
  'failed',
  'lost',
  'indeterminate',
  'unreadable',
  'mismatched',
  'shutdown',
] as const)(
  '移除提交 %s 时原键只写一次，写入前目录保持有效，提交不明隔离原注册',
  (mode) =>
    withSqliteFile(async (path) => {
      await using remote = await startNativeExpertFixture(principal)
      const original = await remote.options()
      const { bootstrap, expertDiscovery } = prepare(path, {
        ...original,
        experts: [],
        candidates: original.experts,
      }).product
      assert(
        expertDiscovery?.experts.restoreSettings &&
          expertDiscovery.registration?.removal,
      )
      const { experts, registration, settings } = expertDiscovery
      const { removal } = registration
      assert(removal)
      const { persistence, owner } = await createSqliteStorage({
        ...sqliteOptions(path, bootstrap.hostEpoch),
        resolveAccess: bootstrap.storage.resolveAccess,
      })
      const lifetime = new AbortController()
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      let writes = 0
      const fault: HarnessPersistence = {
        read: async (scope, work, options) => {
          if (
            !writes ||
            scope.authorization.scopeId !==
              unregistrationReadAuthorization.scopeId
          )
            return persistence.read(scope, work, options)
          if (mode === 'unreadable') throw new Error('移除后不能回读')
          return persistence.read(
            scope,
            async (view) => {
              const reader = view.expertUnregistrations
              assert(reader)
              if (mode !== 'mismatched') return work(view)
              return work({
                ...view,
                expertUnregistrations: {
                  async findRequest(id) {
                    const row = await reader.findRequest(id)
                    assert(row)
                    return {
                      ...row,
                      receipt: {
                        ...row.receipt,
                        discoveryId: crypto.randomUUID(),
                      },
                    }
                  },
                },
              })
            },
            options,
          )
        },
        write: async (...args) => {
          if (
            args[0].authorization.scopeId !==
            unregistrationWriteAuthorization.scopeId
          )
            return persistence.write(...args)
          writes++
          started.resolve()
          await resume.promise
          if (mode === 'failed') return { status: 'failed', cause: '事务失败' }
          const actual = await persistence.write(...args)
          if (mode === 'shutdown') return actual
          assert.equal(actual.status, 'committed')
          if (mode === 'lost') throw new Error('提交后应答丢失')
          return { status: 'indeterminate', cause: '提交不明' }
        },
      }
      try {
        await expertDiscovery.experts.restoreSettings(fault)
        expertDiscovery.start(lifetime.signal)
        await experts.drain()
        const initial = await registration.candidates(access)
        assert(initial.ok)
        const [entry] = initial.value.data.items
        assert(entry)
        const originalRequest = {
          ...entry,
          requestId: crypto.randomUUID(),
          afterDiscoveryId: initial.value.data.discoveryId,
        }
        const registered = await registration.register(access, originalRequest)
        assert(registered.ok)
        const before = experts.readDirectory(access.directory)
        const published = before.experts[0]
        assert(published)
        const listing = await removal.list(removalAccess)
        assert(listing.ok)
        const target = {
          ...entry,
          expectedRevision: 0,
          registrationId: registered.value.discoveryId,
          requestId: crypto.randomUUID(),
          afterDiscoveryId: registered.value.discoveryId,
        }
        for (const bad of [
          { directory: access.write },
          { settings: access.candidates },
          { registrations: access.receipt },
          { receipt: access.receipt },
          { write: access.write },
          {
            write: {
              ...removalAccess.write,
              principal: { ...principal, profileId: 'other' },
            },
          },
          {
            settings: {
              ...removalAccess.settings,
              principal: { ...principal, subjectId: 'other' },
            },
          },
        ]) {
          expect(
            await removal.unregister({ ...removalAccess, ...bad }, target),
          ).toMatchObject({
            ok: false,
            error: { data: { code: 'PERMISSION_DENIED' } },
          })
        }
        expect(writes).toBe(0)
        const first = removal.unregister(removalAccess, target)
        await started.promise
        const duplicate = removal.unregister(removalAccess, target)
        expect(listing.value.canDeliver()).toBe(false)
        expect(before.canDeliver()).toBe(true)
        expect(
          await removal.unregister(removalAccess, {
            ...target,
            expectedRevision: 1,
          }),
        ).toMatchObject({ error: { data: { code: 'REQUEST_ID_CONFLICT' } } })
        expect(
          (
            await removal.unregister(removalAccess, {
              ...target,
              requestId: crypto.randomUUID(),
            })
          ).ok,
        ).toBe(false)
        expect(
          expertDiscovery.refresh(
            { read: access.directory, write: access.refresh },
            target.afterDiscoveryId,
          ).ok,
        ).toBe(false)
        expect((await registration.register(access, originalRequest)).ok).toBe(
          false,
        )
        expect(
          (
            await settings.set(
              {
                ...removalAccess,
                write: { principal, authorization: settingsWriteAuthorization },
              },
              {
                ...entry,
                expectedRevision: 0,
                enabled: false,
                afterDiscoveryId: target.afterDiscoveryId,
              },
            )
          ).ok,
        ).toBe(false)
        expect(writes).toBe(1)
        const check = removal.read(removalAccess, target)
        if (mode === 'shutdown') lifetime.abort()
        resume.resolve()
        const result = await first
        expect(await duplicate).toEqual(result)
        const response = await check
        if (mode === 'failed') {
          expect(result).toMatchObject({
            error: { data: { code: 'HOST_UNAVAILABLE' } },
          })
          expect(before.canDeliver()).toBe(true)
          expect(response).toMatchObject({
            ok: true,
            value: { data: { receipt: null } },
          })
        } else if (mode === 'shutdown') {
          expect(result.ok).toBe(false)
          expect(response.ok).toBe(false)
        } else {
          expect(before.canDeliver()).toBe(false)
          expect(experts.readDirectory(access.directory).experts).toEqual([])
          const available = await registration.candidates(access)
          assert(available.ok)
          if (mode === 'unreadable' || mode === 'mismatched') {
            expect(result).toMatchObject({
              error: { data: { code: 'RESULT_INDETERMINATE' } },
            })
            expect(response).toMatchObject({
              error: { data: { code: 'RESULT_INDETERMINATE' } },
            })
            expect(available.value.data.items).toEqual([])
          } else {
            assert(result.ok)
            expect(response).toMatchObject({
              ok: true,
              value: { data: { receipt: result.value } },
            })
            expect(available.value.data.items).toEqual([entry])
            expect(await removal.unregister(removalAccess, target)).toEqual(
              result,
            )
          }
        }
        expect(writes).toBe(1)
        remote.assertDiscoveredOnce()
      } finally {
        resume.resolve()
        lifetime.abort()
        experts.stop()
        await experts.drain()
        await owner.close()
      }
      using db = new Database(path, { readonly: true })
      const removed = mode !== 'failed' && mode !== 'shutdown'
      expect(
        db.query('SELECT * FROM harness_expert_registrations').all(),
      ).toHaveLength(removed ? 0 : 1)
      expect(
        db.query('SELECT * FROM harness_expert_unregistrations').all(),
      ).toHaveLength(removed ? 1 : 0)
    }),
  10000,
)

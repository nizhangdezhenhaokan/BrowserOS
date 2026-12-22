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

test.each([
  'failed',
  'lost',
  'indeterminate',
  'unreadable',
  'mismatched',
  'shutdown',
] as const)(
  '注册提交 %s 时保留原子发布，原键核对不二次运行写事务',
  (mode) =>
    withSqliteFile(async (path) => {
      await using server = await startNativeExpertFixture(principal)
      const original = await server.options()
      const { bootstrap, expertDiscovery } = prepare(path, {
        ...original,
        experts: [],
        candidates: original.experts,
      }).product
      assert(
        expertDiscovery?.experts.restoreSettings &&
          expertDiscovery.registration,
      )
      const { experts, registration } = expertDiscovery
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
          if (writes && mode === 'unreadable') throw new Error('核对时无法读取')
          return persistence.read(
            scope,
            async (view) => {
              if (!writes || mode !== 'mismatched') return work(view)
              const reader = view.expertRegistrations
              assert(reader)
              return work({
                ...view,
                expertRegistrations: {
                  read: reader.read,
                  async findRequest(id) {
                    const record = await reader.findRequest(id)
                    assert(record)
                    return {
                      ...record,
                      receipt: {
                        ...record.receipt,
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
          writes++
          started.resolve()
          await resume.promise
          if (mode === 'failed')
            return { status: 'failed', cause: '写事务失败' }
          const actual = await persistence.write(...args)
          if (mode === 'shutdown') return actual
          assert.equal(actual.status, 'committed')
          if (mode === 'lost') throw new Error('提交后响应丢失')
          return { status: 'indeterminate', cause: '结果不明' }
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
        const target = {
          ...entry,
          afterDiscoveryId: initial.value.data.discoveryId,
          requestId: crypto.randomUUID(),
        }
        const initialDirectory = experts.readDirectory(access.directory)
        const verifyOriginal = () => {
          expect(initialDirectory.canDeliver()).toBe(true)
          expect(experts.readDirectory(access.directory)).toMatchObject({
            catalogRevision: initialDirectory.catalogRevision,
            experts: [],
          })
        }
        for (const grant of [
          { directory: access.write },
          { candidates: access.directory },
          { receipt: access.candidates },
          { refresh: access.write },
          {
            write: {
              ...access.write,
              principal: { ...principal, profileId: 'other' },
            },
          },
        ]) {
          expect(
            await registration.register({ ...access, ...grant }, target),
          ).toMatchObject({
            ok: false,
            error: { data: { code: 'PERMISSION_DENIED' } },
          })
        }
        expect(writes).toBe(0)
        expect(server.calls()).toBe(0)
        const request = registration.register(access, target)
        await started.promise
        const duplicate = registration.register(access, target)
        expect(initial.value.canDeliver()).toBe(false)
        verifyOriginal()
        if (mode === 'shutdown') lifetime.abort()
        resume.resolve()
        const result = await request
        expect(await duplicate).toEqual(result)
        if (mode === 'shutdown') expect(result.ok).toBe(false)
        else {
          const current = await registration.candidates(access)
          assert(current.ok)
          if (
            mode === 'failed' ||
            mode === 'unreadable' ||
            mode === 'mismatched'
          ) {
            expect(result).toMatchObject({
              ok: false,
              error: {
                data: {
                  code:
                    mode === 'failed'
                      ? 'HOST_UNAVAILABLE'
                      : 'RESULT_INDETERMINATE',
                },
              },
            })
            expect(current.value.data.items).toEqual(
              mode === 'failed' ? [entry] : [],
            )
            verifyOriginal()
            if (mode !== 'failed')
              expect(await registration.read(access, target)).toMatchObject({
                ok: false,
                error: { data: { code: 'RESULT_INDETERMINATE' } },
              })
            expect((await registration.register(access, target)).ok).toBe(false)
          } else {
            assert(result.ok)
            expect(result.value.discoveryId).toBe(
              current.value.data.discoveryId,
            )
            expect(current.value.data.items).toEqual([])
            expect(
              experts.readDirectory(access.directory).experts,
            ).toHaveLength(1)
            expect(await registration.register(access, target)).toEqual(result)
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
        db.query('SELECT request_id FROM harness_expert_registrations').all(),
      ).toHaveLength(mode === 'failed' || mode === 'shutdown' ? 0 : 1)
    }),
  10000,
)

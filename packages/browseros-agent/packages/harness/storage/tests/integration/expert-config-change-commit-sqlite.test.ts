import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  configCandidatesAuthorization,
  configChangeReadAuthorization,
  configChangeWriteAuthorization,
} from '../../../../../apps/server/src/harness/native-expert-config-change'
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
import { registrationListAuthorization } from '../../../../../apps/server/src/harness/native-expert-unregistration'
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

const management = {
  directory: access.directory,
  settings: { principal, authorization: settingsReadAuthorization },
  registrations: { principal, authorization: registrationListAuthorization },
  candidates: { principal, authorization: configCandidatesAuthorization },
  receipt: { principal, authorization: configChangeReadAuthorization },
  write: { principal, authorization: configChangeWriteAuthorization },
  refresh: access.refresh,
}

test.each([
  'failed',
  'lost',
  'indeterminate',
  'unreadable',
  'wrong-batch',
  'wrong-digest',
  'late-revocation',
  'shutdown',
] as const)(
  '配置换版提交 %s 时不重写、不从新目录反推回执，未确认时隔离单个注册',
  (mode) =>
    withSqliteFile(async (path) => {
      await using successor = await startNativeExpertFixture(principal)
      successor.update('new')
      await using remote = await startNativeExpertFixture(
        principal,
        'both',
        successor,
      )
      const original = await remote.options()
      const permission: { scopeId: string; policyRevision: string } = {
        ...configChangeWriteAuthorization,
      }
      const granted = {
        ...management,
        write: { principal, authorization: permission },
      }
      const { bootstrap, expertDiscovery } = prepare(path, original).product
      assert(
        expertDiscovery?.experts.restoreSettings &&
          expertDiscovery.registration?.config,
      )
      const { experts, registration, settings } = expertDiscovery
      const { config } = registration
      assert(config)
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
              configChangeReadAuthorization.scopeId
          )
            return persistence.read(scope, work, options)
          if (mode === 'unreadable') throw new Error('换版后不能回读')
          return persistence.read(
            scope,
            async (view) => {
              const reader = view.expertConfigChanges
              assert(reader)
              if (mode !== 'wrong-batch' && mode !== 'wrong-digest')
                return work(view)
              return work({
                ...view,
                expertConfigChanges: {
                  async findRequest(id) {
                    const row = await reader.findRequest(id)
                    assert(row)
                    return mode === 'wrong-batch'
                      ? {
                          ...row,
                          receipt: {
                            ...row.receipt,
                            discoveryId: crypto.randomUUID(),
                          },
                        }
                      : { ...row, targetDigest: 'a'.repeat(64) }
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
            configChangeWriteAuthorization.scopeId
          )
            return persistence.write(...args)
          writes++
          started.resolve()
          await resume.promise
          if (mode === 'failed') return { status: 'failed', cause: '事务失败' }
          const actual = await persistence.write(...args)
          if (mode === 'shutdown') return actual
          assert.equal(actual.status, 'committed')
          if (mode === 'late-revocation') {
            permission.policyRevision = 'revoked'
            return actual
          }
          if (mode === 'lost') throw new Error('提交应答丢失')
          return { status: 'indeterminate', cause: '提交未确认' }
        },
      }
      try {
        await expertDiscovery.experts.restoreSettings(fault)
        expertDiscovery.start(lifetime.signal)
        await experts.drain()
        const listed = await registration.candidates(access)
        assert(listed.ok)
        const [entry] = listed.value.data.items
        assert(entry)
        const initial = {
          ...entry,
          requestId: crypto.randomUUID(),
          afterDiscoveryId: listed.value.data.discoveryId,
        }
        const registered = await registration.register(access, initial)
        assert(registered.ok)
        const before = experts.readDirectory(access.directory)
        const choices = await config.candidates(management)
        assert(choices.ok)
        const [candidate] = choices.value.data.items
        assert(candidate)
        const target = {
          ...candidate,
          requestId: crypto.randomUUID(),
          expectedRevision: 0,
          afterDiscoveryId: registered.value.discoveryId,
        }
        for (const wrong of [
          { directory: access.write },
          { settings: access.receipt },
          { registrations: access.receipt },
          { receipt: access.receipt },
          { candidates: access.candidates },
          { refresh: access.receipt },
          { write: access.write },
          {
            write: {
              ...management.write,
              principal: { ...principal, profileId: 'other' },
            },
          },
          {
            candidates: {
              ...management.candidates,
              principal: { ...principal, subjectId: 'other' },
            },
          },
        ])
          expect(
            await config.change({ ...management, ...wrong }, target),
          ).toMatchObject({ error: { data: { code: 'PERMISSION_DENIED' } } })
        expect(successor.calls()).toBe(0)
        const one = config.change(granted, target)
        await started.promise
        const duplicate = config.change(management, target)
        expect(choices.value.canDeliver()).toBe(false)
        expect(before.canDeliver()).toBe(true)
        expect((await registration.register(access, initial)).ok).toBe(false)
        expect(
          (
            await settings.set(
              {
                ...management,
                write: { principal, authorization: settingsWriteAuthorization },
              },
              {
                ...entry,
                enabled: false,
                expectedRevision: 0,
                afterDiscoveryId: target.afterDiscoveryId,
              },
            )
          ).ok,
        ).toBe(false)
        const check = config.read(management, target)
        if (mode === 'shutdown') lifetime.abort()
        resume.resolve()
        const result = await one
        expect(await duplicate).toEqual(result)
        const response = await check
        expect(writes).toBe(1)
        successor.assertDiscoveredOnce()
        const after = experts.readDirectory(access.directory)
        if (mode === 'failed') {
          expect(result).toMatchObject({
            error: { data: { code: 'HOST_UNAVAILABLE' } },
          })
          expect(before.canDeliver()).toBe(true)
          expect(after.experts).toEqual(before.experts)
          expect(response).toMatchObject({
            ok: true,
            value: { data: { receipt: null } },
          })
        } else if (mode === 'shutdown') {
          expect(result.ok).toBe(false)
          expect(response.ok).toBe(false)
        } else if (mode === 'indeterminate' || mode === 'lost') {
          assert(result.ok)
          expect(response).toMatchObject({
            ok: true,
            value: { data: { receipt: result.value } },
          })
          expect(after.experts[1]?.name).toBe('Expert new')
          expect(await config.change(management, target)).toEqual(result)
        } else {
          expect(result).toMatchObject({
            error: { data: { code: 'RESULT_INDETERMINATE' } },
          })
          expect(before.canDeliver()).toBe(false)
          expect(after.experts).toEqual(before.experts.slice(0, 1))
          expect(await registration.candidates(access)).toMatchObject({
            ok: true,
            value: { data: { items: [] } },
          })
          expect(await config.candidates(management)).toMatchObject({
            ok: true,
            value: { data: { items: [] } },
          })
          if (mode === 'late-revocation')
            expect(response).toMatchObject({
              ok: true,
              value: { data: { receipt: { requestId: target.requestId } } },
            })
          else
            expect(response).toMatchObject({
              error: { data: { code: 'RESULT_INDETERMINATE' } },
            })
        }
        expect(writes).toBe(1)
      } finally {
        resume.resolve()
        lifetime.abort()
        experts.stop()
        await experts.drain()
        await owner.close()
      }
      using db = new Database(path, { readonly: true })
      expect(
        db.query('SELECT * FROM harness_expert_config_changes').all(),
      ).toHaveLength(mode === 'failed' || mode === 'shutdown' ? 0 : 1)
      expect(
        db.query('SELECT * FROM harness_expert_registrations').all(),
      ).toHaveLength(1)
    }),
  10000,
)

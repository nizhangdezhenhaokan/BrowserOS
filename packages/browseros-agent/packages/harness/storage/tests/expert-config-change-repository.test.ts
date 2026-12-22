import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createSqliteStorage } from '../src/create-sqlite-storage'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from './fixtures/core-sqlite-harness'

test('原注册的配置链隔离读写，比较启停版本后原子迁移，移除保留所有历史回执', () =>
  withSqliteFile(async (path) => {
    const host = 'config-switch'
    const { persistence, owner } = await createSqliteStorage({
      ...sqliteOptions(path, host),
      resolveAccess: async (input) => {
        switch (input.authorization.scopeId) {
          case 'change':
            return { type: 'expert-config-change' }
          case 'register':
            return { type: 'expert-registration' }
          case 'remove':
            return { type: 'expert-unregistration' }
          case 'settings':
            return { type: 'expert-settings' }
          default:
            return { type: 'profile' }
        }
      },
    })
    const access = <Kind extends 'read' | 'write'>(
      scopeId: string,
      kind: Kind,
    ) => {
      const base = scope(host, kind)
      return { ...base, authorization: { ...base.authorization, scopeId } }
    }
    const expertId = 'reports'
    const configRevision = 'original'
    const key = { expertId, configRevision }
    const registration = {
      configDigest: 'a'.repeat(64),
      receipt: {
        ...key,
        requestId: crypto.randomUUID(),
        previousDiscoveryId: crypto.randomUUID(),
        discoveryId: crypto.randomUUID(),
      },
    }
    const registrationId = registration.receipt.discoveryId
    const target = {
      ...key,
      registrationId,
      expectedRevision: 2,
      targetConfigRevision: 'new',
      requestId: crypto.randomUUID(),
      previousDiscoveryId: registrationId,
      discoveryId: crypto.randomUUID(),
    }
    const change = {
      configDigest: registration.configDigest,
      targetDigest: 'b'.repeat(64),
      receipt: target,
    }
    const read = access('change', 'read')
    const find = (principal = read.principal) =>
      persistence.read({ ...read, principal }, async (view) => {
        expect(view.expertSettings).toBeUndefined()
        expect(view.expertRegistrations).toBeUndefined()
        expect(view.expertUnregistrations).toBeUndefined()
        return view.expertConfigChanges?.findRequest(target.requestId)
      })
    const apply = (
      row = change,
      rollback = false,
      principal = read.principal,
    ) =>
      persistence.write(
        { ...access('change', 'write'), principal },
        async (tx) => {
          assert(tx.writeExpertConfigChanges)
          expect(tx.writeExpertRegistrations).toBeUndefined()
          expect(tx.writeExpertUnregistrations).toBeUndefined()
          expect(tx.writeExpertSettings).toBeUndefined()
          const value = await tx.writeExpertConfigChanges.change(row)
          return {
            action: 'commit',
            value,
            checkCommit: () => (rollback ? { value: false } : undefined),
          }
        },
      )
    const set = (revision: number, enabled: boolean) =>
      persistence.write(access('settings', 'write'), async (tx) => ({
        action: 'commit',
        value: await tx.writeExpertSettings?.set(
          { ...key, enabled: !enabled, revision },
          enabled,
        ),
      }))
    const setting = (version: string) =>
      persistence.read(access('settings', 'read'), async (v) =>
        v.expertSettings?.read({ expertId, configRevision: version }),
      )
    const current = () =>
      persistence.read(access('register', 'read'), async (v) =>
        v.expertRegistrations?.read(key),
      )
    const original = () =>
      persistence.read(access('register', 'read'), async (v) =>
        v.expertRegistrations?.findRequest(registration.receipt.requestId),
      )
    const otherProfile = { ...read.principal, profileId: 'different' }
    const otherSubject = { ...read.principal, subjectId: 'different' }
    try {
      for (const scopeId of ['register', 'settings', 'remove', 'ordinary'])
        await persistence.read(access(scopeId, 'read'), async (v) => {
          expect(v.expertConfigChanges).toBeUndefined()
        })
      await expect(
        persistence.read(read, (v) => v.threads.read('x')),
      ).rejects.toThrow('授权范围')
      expect(await apply()).toMatchObject({ value: false })
      await persistence.write(access('register', 'write'), async (tx) => ({
        action: 'commit',
        value: await tx.writeExpertRegistrations?.insert(registration),
      }))
      await set(0, false)
      expect(
        await apply({ ...change, receipt: { ...target, expectedRevision: 1 } }),
      ).toMatchObject({ value: false })
      await set(1, true)
      for (const wrong of [
        { expectedRevision: 0 },
        { configRevision: 'other' },
        { registrationId: crypto.randomUUID() },
      ])
        expect(
          await apply({ ...change, receipt: { ...target, ...wrong } }),
        ).toMatchObject({ value: false })
      expect(
        await apply({ ...change, configDigest: 'c'.repeat(64) }),
      ).toMatchObject({ value: false })
      expect(await apply(change, false, otherProfile)).toMatchObject({
        value: false,
      })
      expect(await apply(change, false, otherSubject)).toMatchObject({
        value: false,
      })
      expect(await apply(change, true)).toMatchObject({ status: 'rolled-back' })
      expect(await find()).toBeNull()
      expect(await current()).toEqual(registration)
      expect(await setting('original')).toMatchObject({
        revision: 2,
        enabled: true,
      })
      expect(await setting('new')).toMatchObject({ revision: 0 })
      expect(
        (await Promise.all([apply(), apply()])).filter(
          (result) => result.status === 'committed' && result.value,
        ),
      ).toHaveLength(1)
      expect(await find()).toEqual(change)
      expect(await find(otherSubject)).toBeNull()
      expect(await find(otherProfile)).toBeNull()
      expect(await original()).toEqual(registration)
      expect(await current()).toEqual({
        ...registration,
        successors: [
          { configRevision: 'new', configDigest: change.targetDigest },
        ],
      })
      expect(await setting('original')).toMatchObject({ revision: 0 })
      expect(await setting('new')).toMatchObject({ revision: 2, enabled: true })
      const next = {
        ...change,
        configDigest: change.targetDigest,
        targetDigest: 'c'.repeat(64),
        receipt: {
          ...target,
          configRevision: 'new',
          targetConfigRevision: 'latest',
          previousDiscoveryId: target.discoveryId,
          requestId: crypto.randomUUID(),
          discoveryId: crypto.randomUUID(),
        },
      }
      for (const wrong of [
        { targetConfigRevision: configRevision },
        { requestId: target.requestId },
        { previousDiscoveryId: target.previousDiscoveryId },
        {
          discoveryId: target.discoveryId,
          previousDiscoveryId: crypto.randomUUID(),
        },
      ])
        expect(
          await apply({ ...next, receipt: { ...next.receipt, ...wrong } }),
        ).toMatchObject({ value: false })
      expect(await apply(next)).toMatchObject({ value: true })
      expect(await setting('latest')).toMatchObject({
        revision: 2,
        enabled: true,
      })
      const receipt = {
        expertId,
        configRevision: 'latest',
        registrationId,
        expectedRevision: 2,
        requestId: crypto.randomUUID(),
        previousDiscoveryId: next.receipt.discoveryId,
        discoveryId: crypto.randomUUID(),
      }
      const remove = (version: string, digest: string) =>
        persistence.write(access('remove', 'write'), async (tx) => ({
          action: 'commit',
          value: await tx.writeExpertUnregistrations?.remove({
            receipt: { ...receipt, configRevision: version },
            configDigest: digest,
          }),
        }))
      expect(
        await remove(configRevision, registration.configDigest),
      ).toMatchObject({ value: false })
      expect(await remove('latest', next.targetDigest)).toMatchObject({
        value: true,
      })
      expect(await current()).toBeNull()
      expect(await find()).toEqual(change)
      expect(await original()).toEqual(registration)
      expect(await setting('latest')).toMatchObject({ revision: 0 })
      expect(
        await persistence.read(access('remove', 'read'), async (v) =>
          v.expertUnregistrations?.findRequest(receipt.requestId),
        ),
      ).toEqual({ receipt, configDigest: next.targetDigest })
    } finally {
      await owner.close()
    }
  }))
